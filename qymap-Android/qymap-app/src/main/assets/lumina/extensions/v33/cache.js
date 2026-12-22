/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v33/cache.js
 * 路段缓存：按 起终点、坐标版本、模式、服务商、时间窗口 隔离。
 * 并发上限、请求去重、超时取消、退避与过期标记。
 * 状态语义（02 文档）：available/estimated/unknown/unreachable/stale。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v33cache = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var MAX_CONCURRENT = 4;
  var DEFAULT_TIMEOUT_MS = 8000;

  function cacheKey(fromId, toId, mode, providerKind, coordVersion) {
    return C.segmentKey(fromId, toId, mode) + "#" + providerKind + "#" + (coordVersion || "v0");
  }

  function createSegmentCache(options) {
    options = options || {};
    var now = options.now || function () { return Date.now(); };
    var storage = options.storage || null; // 可选持久层（Map 兜底）
    var timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    var inflight = new Map();   // key -> Promise（请求去重）
    var store = new Map();      // key -> { segment, cachedAt }
    var coordVersion = options.coordVersion || "v0";

    function isExpired(entry) {
      if (!entry) return true;
      var seg = entry.segment;
      if (!seg || seg.status === "unknown" || seg.status === "unreachable") return false; // 非过期语义，按状态处理
      if (seg.validUntil) {
        return Date.parse(seg.validUntil) <= now();
      }
      var age = now() - entry.cachedAt;
      var ttl = options.ttlMs || 10 * 60 * 1000;
      return age > ttl;
    }

    return {
      get: function (fromId, toId, mode, providerKind) {
        var key = cacheKey(fromId, toId, mode, providerKind, coordVersion);
        var entry = store.get(key);
        if (!entry) return { hit: false };
        if (isExpired(entry)) {
          // 过期：保留数据但标记 stale（不删除，供降级显示）
          return { hit: true, stale: true, segment: markStale(entry.segment) };
        }
        return { hit: true, stale: false, segment: entry.segment };
      },

      put: function (segment) {
        var v = C.validateSegment(segment);
        if (!v.ok) return { ok: false, error: C.err("invalid_input", v.reason, false) };
        var key = cacheKey(segment.fromId, segment.toId, segment.mode, segment.source, coordVersion);
        store.set(key, { segment: segment, cachedAt: now() });
        if (storage && typeof storage.setItem === "function") {
          try { storage.setItem("segcache:" + key, JSON.stringify({ segment: segment, cachedAt: now() })); } catch (e) { /* 忽略持久化失败 */ }
        }
        return { ok: true };
      },

      /* 带去重、并发上限、超时取消的获取流程 */
      fetch: function (fromId, toId, mode, providerKind, loader) {
        var key = cacheKey(fromId, toId, mode, providerKind, coordVersion);
        if (inflight.has(key)) return inflight.get(key); // 请求去重
        if (inflight.size >= MAX_CONCURRENT) {
          return Promise.resolve({ ok: false, error: C.err("rate_limited", "并发请求达上限（" + MAX_CONCURRENT + "），稍后重试", true) });
        }
        var p = new Promise(function (resolve) {
          var done = false;
          var timer = options.setTimeout
            ? options.setTimeout(function () {
                if (done) return;
                done = true;
                inflight.delete(key);
                resolve({ ok: false, error: C.err("timeout", "路网请求超时，可稍后重试或使用缓存", true) });
              }, timeoutMs)
            : null;
          Promise.resolve()
            .then(function () { return loader(fromId, toId, mode); })
            .then(function (res) {
              if (done) return;
              done = true;
              if (timer && options.clearTimeout) options.clearTimeout(timer);
              inflight.delete(key);
              if (res && res.ok && res.segment) {
                var pv = C.validateSegment(res.segment);
                if (!pv.ok) { resolve({ ok: false, error: C.err("invalid_input", pv.reason, false) }); return; }
                this.put(res.segment);
                resolve({ ok: true, segment: res.segment });
              } else if (res && res.error) {
                resolve({ ok: false, error: res.error });
              } else {
                resolve({ ok: false, error: C.err("missing_data", "提供者未返回有效路段", true) });
              }
            }.bind(this))
            .catch(function () {
              if (done) return;
              done = true;
              if (timer && options.clearTimeout) options.clearTimeout(timer);
              inflight.delete(key);
              resolve({ ok: false, error: C.err("offline", "路网请求失败（可能离线），可使用缓存或手动录入", true) });
            });
        }.bind(this));
        inflight.set(key, p);
        return p;
      },

      /* 坐标版本变更：整体失效（缓存按坐标版本隔离） */
      bumpCoordVersion: function (version) {
        coordVersion = String(version || "v0");
        store.clear();
        return { ok: true, coordVersion: coordVersion };
      },

      getCoordVersion: function () { return coordVersion; },

      size: function () { return store.size; },

      dispose: function () {
        inflight.clear();
        store.clear();
      }
    };
  }

  function markStale(segment) {
    return Object.assign({}, segment, {
      status: "stale",
      validUntil: segment.validUntil || new Date().toISOString()
    });
  }

  return {
    createSegmentCache: createSegmentCache,
    cacheKey: cacheKey,
    MAX_CONCURRENT: MAX_CONCURRENT,
    DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS
  };
});
