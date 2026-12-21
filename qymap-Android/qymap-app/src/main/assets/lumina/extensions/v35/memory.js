/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v35/memory.js
 * 出行记忆：默认关闭跨行程记忆。用户主动保存后仅记录：
 * 稳定成员标识、偏好标签、来源、确认次数、最近时间、过期时间。
 * 访客隔离（不同账号互不可见）；不存聊天全文、原图、精确轨迹。
 * 支持查看原因、编辑、删除单条、一键清空、撤回授权。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("../shared/store.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v35memory = factory(root.Lumina36.contracts, root.Lumina36.store);
  }
})(typeof self !== "undefined" ? self : this, function (C, StoreMod) {
  "use strict";

  var DEFAULT_TTL_DAYS = 180;
  var ALLOWED_TAGS = ["爬山", "漂流", "游泳", "逛街", "江景", "拍照", "摄影", "咖啡",
    "美食", "散步", "亲子", "温泉", "人文", "公园", "夜景", "少走"];
  var SENSITIVE_FIELDS = ["budget", "illness", "taboo", "disability", "religion", "politics"];

  /* storage 注入（浏览器 localStorage / Node MemoryStorage）；namespace=成员账号键（访客隔离） */
  function createMemory(options) {
    options = options || {};
    var storage = options.storage || StoreMod.createMemoryStorage();
    var namespace = "mem:" + (options.userId || "guest"); // 访客默认独立命名空间
    var store = new StoreMod.Store(storage, namespace);
    var now = options.now || function () { return new Date().toISOString(); };
    var rng = options.rng || Math.random;
    var ttlDays = options.ttlDays || DEFAULT_TTL_DAYS;
    var crossTripEnabled = false; // 默认关闭跨行程记忆

    function loadAll() {
      var keys = store.keys().filter(function (k) { return k.indexOf("entry_") === 0; });
      return keys.map(function (k) { return store.get(k); }).filter(Boolean);
    }

    function save(entry) {
      var v = validateEntry(entry);
      if (!v.ok) return v;
      return store.set("entry_" + entry.entryId, entry);
    }

    function validateEntry(entry) {
      if (!entry || typeof entry !== "object") return { ok: false, error: C.err("invalid_input", "记忆条目非法", false) };
      if (!entry.entryId) return { ok: false, error: C.err("invalid_input", "缺少 entryId", false) };
      if (typeof entry.memberId !== "string" || entry.memberId.length > 4) {
        return { ok: false, error: C.err("invalid_input", "memberId 非法", false) };
      }
      if (ALLOWED_TAGS.indexOf(entry.tag) < 0 && entry.field !== "lowWalking") {
        return { ok: false, error: C.err("invalid_input", "偏好标签不在白名单", false) };
      }
      // 敏感档案绝不自动建立
      if (entry.field && SENSITIVE_FIELDS.indexOf(entry.field) >= 0 && entry.origin !== "explicit_user") {
        return { ok: false, error: C.err("permission_denied", "敏感档案只能由用户显式建立，不能自动推断", false) };
      }
      return { ok: true };
    }

    function isExpired(entry, nowIso) {
      if (!entry.expiresAt) return false;
      return Date.parse(entry.expiresAt) <= Date.parse(nowIso);
    }

    return {
      getCapabilities: function () {
        return {
          crossTripMemory: crossTripEnabled,
          guestIsolation: true,
          maxTtlDays: ttlDays
        };
      },

      /* ---------------- 授权开关 ---------------- */
      enableCrossTrip: function () { crossTripEnabled = true; return { ok: true }; },
      disableCrossTrip: function () {
        crossTripEnabled = false;
        return { ok: true, note: "撤回授权：记忆停止使用（不自动删除数据，可手动清空）" };
      },
      isCrossTripEnabled: function () { return crossTripEnabled; },

      /* ---------------- 用户主动保存 ---------------- */
      save: function (input) {
        if (!input || input.origin !== "explicit_user") {
          return { ok: false, error: C.err("permission_denied", "记忆只能由用户主动保存（origin=explicit_user）", false) };
        }
        var entry = {
          entryId: C.newId("mem", rng),
          memberId: String(input.memberId || "").slice(0, 4),
          field: input.field || "preferTag",
          tag: input.tag || null,
          value: input.value === undefined ? null : input.value,
          origin: "explicit_user",
          source: input.source || "manual",
          confirmCount: 1,
          firstSeenAt: now(),
          lastSeenAt: now(),
          expiresAt: new Date(Date.parse(now()) + ttlDays * 86400 * 1000).toISOString(),
          note: typeof input.note === "string" ? input.note.slice(0, 200) : null
        };
        var res = save(entry);
        return res.ok ? { ok: true, entry: entry } : res;
      },

      /* ---------------- 按确认频次与时间衰减排序 ---------------- */
      list: function () {
        var nowIso = now();
        return loadAll()
          .filter(function (e) { return !isExpired(e, nowIso); })
          .sort(function (a, b) {
            // 得分 = 确认次数 × 时间衰减（半衰期 30 天）
            var sa = a.confirmCount * decayFactor(a.lastSeenAt, nowIso);
            var sb = b.confirmCount * decayFactor(b.lastSeenAt, nowIso);
            if (sb !== sa) return sb - sa;
            return String(a.entryId).localeCompare(String(b.entryId));
          });
      },

      /* 含过期项（供清理/查看过期） */
      listAllWithState: function () {
        var nowIso = now();
        return loadAll().map(function (e) {
          return { entry: e, expired: isExpired(e, nowIso) };
        });
      },

      findReason: function (entryId) {
        var e = store.get("entry_" + entryId);
        if (!e) return { ok: false, error: C.err("not_found", "记忆条目不存在", false) };
        return {
          ok: true,
          reason: "来源 " + e.source + " · 确认 " + e.confirmCount + " 次 · 最近 " + e.lastSeenAt +
            (isExpired(e, now()) ? " · 已过期" : "")
        };
      },

      edit: function (entryId, patch) {
        var e = store.get("entry_" + entryId);
        if (!e) return { ok: false, error: C.err("not_found", "记忆条目不存在", false) };
        if (patch && typeof patch.note === "string") e.note = patch.note.slice(0, 200);
        if (patch && typeof patch.tag === "string" && ALLOWED_TAGS.indexOf(patch.tag) >= 0) e.tag = patch.tag;
        e.lastSeenAt = now();
        var res = save(e);
        return res.ok ? { ok: true, entry: e } : res;
      },

      bumpConfirm: function (entryId) {
        var e = store.get("entry_" + entryId);
        if (!e) return { ok: false, error: C.err("not_found", "记忆条目不存在", false) };
        e.confirmCount += 1;
        e.lastSeenAt = now();
        save(e);
        return { ok: true };
      },

      remove: function (entryId) {
        store.remove("entry_" + entryId);
        return { ok: true };
      },

      clearAll: function () {
        // v3.6.1 修复：条目键为 "entry_<id>"（与 save/remove 一致），原 "entry/" 前缀删错键导致清空失效
        loadAll().forEach(function (e) { store.remove("entry_" + e.entryId); });
        return { ok: true, note: "已清空全部记忆" };
      },

      /* 记忆只生成可拒绝的软建议（优先级低于本次明确表达） */
      softSuggest: function (memberId, currentFacts) {
        if (!crossTripEnabled) return { ok: false, error: C.err("capability_unconfigured", "跨行程记忆未开启", false) };
        var nowIso = now();
        var all = loadAll().filter(function (e) {
          return e.memberId === memberId && !isExpired(e, nowIso);
        });
        var suggestions = [];
        var droppedByConflict = 0;
        all.forEach(function (e) {
          if (conflictsWithCurrent(e, currentFacts)) { droppedByConflict += 1; return; }
          suggestions.push({
            entryId: e.entryId,
            kind: "soft",
            field: e.field,
            tag: e.tag,
            value: e.value,
            reason: "历史确认 " + e.confirmCount + " 次（可拒绝）"
          });
        });
        return { ok: true, suggestions: suggestions, droppedByConflict: droppedByConflict };
      },

      /* 冷启动：首次无历史时不推断 */
      hasHistory: function (memberId) {
        var nowIso = now();
        return loadAll().some(function (e) { return e.memberId === memberId && !isExpired(e, nowIso); });
      },

      clearExpired: function () {
        var nowIso = now();
        var removed = 0;
        loadAll().forEach(function (e) {
          if (isExpired(e, nowIso)) { store.remove("entry_" + e.entryId); removed++; }
        });
        return { ok: true, removed: removed };
      }
    };
  }

  function decayFactor(lastSeenAt, nowIso) {
    var days = Math.max(0, (Date.parse(nowIso) - Date.parse(lastSeenAt)) / 86400000);
    return Math.pow(0.5, days / 30); // 半衰期 30 天
  }

  function conflictsWithCurrent(entry, currentFacts) {
    // 本次明确 excludedTag 与记忆 preferTag 冲突 → 硬限制优先，不建议
    if (!currentFacts || !Array.isArray(currentFacts)) return false;
    return currentFacts.some(function (f) {
      if (f.field === "excludedTag" && entry.field === "preferTag") return f.value === entry.tag;
      if (f.field === "preferTag" && entry.field === "excludedTag") return f.value === entry.tag;
      if (f.field === entry.field && entry.field === "lowWalking") return f.value !== entry.value;
      return false;
    });
  }

  return {
    createMemory: createMemory,
    ALLOWED_TAGS: ALLOWED_TAGS,
    SENSITIVE_FIELDS: SENSITIVE_FIELDS,
    decayFactor: decayFactor
  };
});
