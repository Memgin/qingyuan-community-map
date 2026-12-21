/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/shared/flags.js
 * 功能开关：六模块各自独立开关，默认全部关闭（可回滚到 rc3 行为）。
 * 持久化经注入的 storage（浏览器 localStorage / Node 内存或临时目录）。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.flags = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var STORAGE_KEY = "lumina-v36-flags-v1";

  var FLAG_DEFS = {
    v31_import: { label: "随手一发 · 多模态导入", defaultOn: false },
    v32_rooms: { label: "一人一句 · 同行房间", defaultOn: false },
    v33_matrix: { label: "真实可达 · 道路时间矩阵", defaultOn: false },
    v34_guardian: { label: "一路守护 · 动态风险与重排", defaultOn: false },
    v35_memory: { label: "出行记忆与社区可信度", defaultOn: false },
    v36_companion: { label: "设备协同 · 手表协议", defaultOn: false },
    // v3.6.1：开发测试模式。开启后才允许本地样例（fixture）与模拟手表进入面板，
    // 且面板显著标注【模拟数据】；正式数据流绝不静默混入 fixture。
    dev_mode: { label: "开发测试模式（样例与模拟设备，需明确开启）", defaultOn: false }
  };

  var FLAG_KEYS = Object.keys(FLAG_DEFS);

  function Flags(storage) {
    this._storage = storage || null;
    this._flags = readStored(storage);
  }

  function readStored(storage) {
    var out = {};
    if (!storage) return out;
    try {
      var raw = storage.getItem(STORAGE_KEY);
      if (!raw) return out;
      var parsed = JSON.parse(String(raw));
      if (parsed && typeof parsed === "object") {
        FLAG_KEYS.forEach(function (k) {
          if (typeof parsed[k] === "boolean") out[k] = parsed[k];
        });
      }
    } catch (e) { /* 损坏数据视为无开关记录，回到默认关闭 */ }
    return out;
  }

  Flags.prototype.isEnabled = function (key) {
    if (!FLAG_DEFS[key]) return false;
    if (typeof this._flags[key] === "boolean") return this._flags[key];
    return FLAG_DEFS[key].defaultOn;
  };

  Flags.prototype.set = function (key, value) {
    if (!FLAG_DEFS[key] || typeof value !== "boolean") return false;
    this._flags[key] = value;
    return this._persist();
  };

  Flags.prototype.enable = function (key) { return this.set(key, true); };
  Flags.prototype.disable = function (key) { return this.set(key, false); };

  Flags.prototype.resetAll = function () {
    this._flags = {};
    return this._persist();
  };

  Flags.prototype.snapshot = function () {
    var out = {};
    FLAG_KEYS.forEach(function (k) {
      out[k] = {
        enabled: this.isEnabled(k),
        label: FLAG_DEFS[k].label,
        defaultOn: FLAG_DEFS[k].defaultOn
      };
    }, this);
    return out;
  };

  Flags.prototype.enabledKeys = function () {
    return FLAG_KEYS.filter(function (k) { return this.isEnabled(k); }, this);
  };

  Flags.prototype._persist = function () {
    if (!this._storage) return true;
    try {
      this._storage.setItem(STORAGE_KEY, JSON.stringify(this._flags));
      return true;
    } catch (e) {
      return false;
    }
  };

  Flags.KEYS = FLAG_KEYS;
  Flags.DEFS = FLAG_DEFS;
  Flags.STORAGE_KEY = STORAGE_KEY;

  return Flags;
});
