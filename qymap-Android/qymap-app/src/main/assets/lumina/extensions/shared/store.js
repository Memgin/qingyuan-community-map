/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/shared/store.js
 * 命名空间隔离的本地持久化：trip / room / member / 版本维度的键前缀隔离。
 * 只存已确认的最少字段；原始聊天、图片与音频不进入此存储。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.store = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MAX_VALUE_CHARS = 256 * 1024;

  function safeKeyPart(part) {
    var s = String(part == null ? "" : part);
    var cleaned = s.replace(/[^A-Za-z0-9_\-.]/g, "_").slice(0, 64);
    return cleaned || "_";
  }

  function Store(storage, namespace) {
    this._storage = storage || null;
    this._ns = safeKeyPart(namespace || "lumina36");
  }

  Store.prototype._fullKey = function (key) {
    return this._ns + ":" + safeKeyPart(key);
  };

  Store.prototype.get = function (key, fallback) {
    if (!this._storage) return fallback != null ? fallback : null;
    try {
      var raw = this._storage.getItem(this._fullKey(key));
      if (raw == null) return fallback != null ? fallback : null;
      var parsed = JSON.parse(String(raw));
      return parsed;
    } catch (e) {
      return fallback != null ? fallback : null;
    }
  };

  Store.prototype.set = function (key, value) {
    if (!this._storage) return { ok: false, reason: "no_storage" };
    var json;
    try { json = JSON.stringify(value); } catch (e) { return { ok: false, reason: "not_serializable" }; }
    if (json == null || json.length > MAX_VALUE_CHARS) return { ok: false, reason: "value_too_large" };
    try {
      this._storage.setItem(this._fullKey(key), json);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: "storage_write_failed" };
    }
  };

  Store.prototype.remove = function (key) {
    if (!this._storage) return true;
    try { this._storage.removeItem(this._fullKey(key)); return true; } catch (e) { return false; }
  };

  Store.prototype.keys = function () {
    if (!this._storage) return [];
    var out = [];
    var prefix = this._ns + ":";
    try {
      var n = this._storage.length;
      for (var i = 0; i < n; i++) {
        var k = this._storage.key(i);
        if (typeof k === "string" && k.indexOf(prefix) === 0) out.push(k.slice(prefix.length));
      }
    } catch (e) { /* 忽略 */ }
    return out;
  };

  Store.prototype.clearNamespace = function () {
    this.keys().forEach(function (k) { this.remove(k); }, this);
    return true;
  };

  /* 作用域键：不同行程、房间、成员、版本互相隔离 */
  Store.scopeTrip = function (tripId, key) { return "trip/" + safeKeyPart(tripId) + "/" + safeKeyPart(key); };
  Store.scopeRoom = function (roomId, key) { return "room/" + safeKeyPart(roomId) + "/" + safeKeyPart(key); };
  Store.scopeMember = function (memberId, key) { return "member/" + safeKeyPart(memberId) + "/" + safeKeyPart(key); };

  /* ---------------- 内存存储（测试与降级） ---------------- */
  function MemoryStorage() {
    this._map = {};
  }
  MemoryStorage.prototype.getItem = function (k) {
    return Object.prototype.hasOwnProperty.call(this._map, k) ? this._map[k] : null;
  };
  MemoryStorage.prototype.setItem = function (k, v) { this._map[String(k)] = String(v); };
  MemoryStorage.prototype.removeItem = function (k) { delete this._map[String(k)]; };
  MemoryStorage.prototype.key = function (i) { return Object.keys(this._map)[i] || null; };
  Object.defineProperty(MemoryStorage.prototype, "length", {
    get: function () { return Object.keys(this._map).length; }
  });

  function createMemoryStorage() { return new MemoryStorage(); }

  return {
    Store: Store,
    MemoryStorage: MemoryStorage,
    createMemoryStorage: createMemoryStorage,
    safeKeyPart: safeKeyPart,
    scopeTrip: Store.scopeTrip,
    scopeRoom: Store.scopeRoom,
    scopeMember: Store.scopeMember
  };
});
