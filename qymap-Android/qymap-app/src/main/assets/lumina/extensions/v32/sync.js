/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v32/sync.js
 * 增量同步：前台 HTTP 轮询 + 指数退避；后台/页面不可见时暂停。
 * 当前 Pages Functions + D1 仅提供 HTTP 传输——未实现 WebSocket，
 * 也不声称已实现实时推送。离线时保留本地草稿，禁止显示他人已同意。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v32sync = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var BASE_INTERVAL_MS = 2000;
  var MAX_INTERVAL_MS = 30000;
  var MAX_BACKOFF_FACTOR = 8;
  var MAX_EVENTS_PER_POLL = 100;

  function createSyncLoop(options) {
    options = options || {};
    var fetchFn = options.fetch || (typeof fetch === "function" ? fetch : null);
    var setTimeoutFn = options.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
    var clearTimeoutFn = options.clearTimeout || (typeof clearTimeout === "function" ? clearTimeout : null);
    var nowFn = options.now || function () { return Date.now(); };
    var isForeground = options.isForeground || function () { return true; };

    if (!fetchFn || !setTimeoutFn) {
      return { start: function () { return false; }, stop: function () { }, getState: function () { return { running: false, transport: "unavailable" }; } };
    }

    var cursor = 0;
    var consecutiveFailures = 0;
    var timer = null;
    var running = false;
    var disposed = false;
    var pending = null; // in-flight 防重入
    var listeners = [];

    function intervalMs() {
      var factor = Math.min(Math.pow(2, consecutiveFailures), MAX_BACKOFF_FACTOR);
      return Math.min(BASE_INTERVAL_MS * factor, MAX_INTERVAL_MS);
    }

    function emit(ev) {
      listeners.forEach(function (fn) {
        try { fn(ev); } catch (e) { /* 单订阅者异常不阻塞 */ }
      });
    }

    async function pollOnce() {
      if (disposed || pending) return;
      if (!isForeground()) return; // 后台暂停
      var reqId = C.newId("poll");
      pending = reqId;
      try {
        var url = options.buildUrl(cursor);
        var resp = await fetchFn(url, options.buildRequest ? options.buildRequest(cursor) : { method: "GET" });
        if (pending !== reqId) return; // 期间被 stop/重置：丢弃过期响应
        if (!resp.ok) {
          throw new Error("http_" + resp.status);
        }
        var data = await resp.json();
        if (pending !== reqId) return;
        if (data && data.resync) {
          cursor = 0;
          emit({ type: "resync", reason: data.reason, nextCursor: data.nextCursor });
        } else if (data && Array.isArray(data.events)) {
          data.events.forEach(function (ev) {
            // 过期事件（seq <= cursor）丢弃；乱序保护
            if (typeof ev.seq === "number" && ev.seq <= cursor) return;
            emit({ type: "event", event: ev });
            if (typeof ev.seq === "number") cursor = Math.max(cursor, ev.seq);
          });
          if (typeof data.revision === "number") {
            emit({ type: "revision", revision: data.revision });
          }
        }
        consecutiveFailures = 0;
      } catch (e) {
        if (pending !== reqId) return;
        // v3.6.1：401 = 登录态失效，终止轮询并如实上报（保留本地草稿），不得按离线无限退避重试
        var msg = String(e && e.message || "");
        var httpStatus = /^http_(\d+)$/.exec(msg) ? Number(/^http_(\d+)$/.exec(msg)[1]) : null;
        if (httpStatus === 401 || httpStatus === 403) {
          running = false;
          if (timer && clearTimeoutFn) { clearTimeoutFn(timer); timer = null; }
          emit({
            type: "auth_expired",
            status: httpStatus,
            error: C.err("permission_denied", httpStatus === 401 ? "登录态已失效，已暂停同步（本地草稿保留）" : "无权限访问该房间，已暂停同步", false)
          });
          return;
        }
        consecutiveFailures += 1;
        emit({
          type: "error",
          error: C.err("offline", "同步失败（第 " + consecutiveFailures + " 次），已退避重试", true)
        });
      } finally {
        if (pending === reqId) pending = null;
      }
    }

    function schedule() {
      if (disposed || !running) return;
      if (timer && clearTimeoutFn) clearTimeoutFn(timer);
      timer = setTimeoutFn(async function () {
        timer = null;
        if (disposed || !running) return;
        if (!isForeground()) { schedule(); return; }
        await pollOnce();
        schedule();
      }, intervalMs());
    }

    return {
      start: function (fromCursor) {
        if (disposed) return false;
        if (typeof fromCursor === "number") cursor = Math.max(0, fromCursor);
        running = true;
        schedule();
        return true;
      },
      stop: function () {
        running = false;
        pending = null; // 在飞响应视为过期
        if (timer && clearTimeoutFn) { clearTimeoutFn(timer); timer = null; }
        return true;
      },
      /** 主动拉取一次（前台刷新 / 重连后立即同步最新快照指示） */
      pollNow: function () { return pollOnce(); },
      /** 重连：仅同步最新游标之后的增量；游标失效时由服务端 resync 指示重取快照 */
      reconnect: function (fromCursor) {
        if (typeof fromCursor === "number" && fromCursor >= 0) cursor = fromCursor;
        consecutiveFailures = 0;
        running = true;
        schedule();
        return this.pollNow();
      },
      onEvent: function (fn) {
        if (typeof fn === "function") { listeners.push(fn); return true; }
        return false;
      },
      getCursor: function () { return cursor; },
      getState: function () {
        return {
          running: running && !disposed,
          cursor: cursor,
          consecutiveFailures: consecutiveFailures,
          nextIntervalMs: intervalMs(),
          transport: "http-polling", // 明确：不是 WebSocket，不是实时推送
          inFlight: Boolean(pending)
        };
      },
      dispose: function () {
        disposed = true;
        this.stop();
        listeners = [];
      }
    };
  }

  /* ---------------- 离线草稿 ---------------- */
  function createOfflineDraft(storage, tripId) {
    var key = "room_draft:" + tripId;
    return {
      save: function (text) {
        if (!storage || typeof storage.setItem !== "function") return { ok: false, reason: "no_storage" };
        try {
          storage.setItem(key, JSON.stringify({ text: String(text || "").slice(0, 2000), savedAt: new Date().toISOString() }));
          return { ok: true };
        } catch (e) { return { ok: false, reason: "write_failed" }; }
      },
      load: function () {
        if (!storage || typeof storage.getItem !== "function") return null;
        try {
          var raw = storage.getItem(key);
          if (!raw) return null;
          var parsed = JSON.parse(String(raw));
          return parsed && typeof parsed.text === "string" ? parsed : null;
        } catch (e) { return null; }
      },
      clear: function () {
        if (storage && typeof storage.removeItem === "function") { storage.removeItem(key); return true; }
        return false;
      }
    };
  }

  /* ---------------- 持久化待同步发布队列（按账号+房间隔离，保存稳定 mutationId / proposalId / baseRoomRevision） ---------------- */
  function createPersistentOutbox(storage, accountKey, roomId) {
    var acct = String(accountKey || "anon");
    var rid = String(roomId || "default");
    var key = "lumina_room_outbox:" + acct + ":" + rid;

    function readAll() {
      if (!storage || typeof storage.getItem !== "function") return [];
      try {
        var raw = storage.getItem(key);
        if (!raw) return [];
        var parsed = JSON.parse(String(raw));
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) { return []; }
    }

    function writeAll(items) {
      if (!storage || typeof storage.setItem !== "function") return { ok: false, reason: "no_storage" };
      try {
        storage.setItem(key, JSON.stringify(items));
        return { ok: true };
      } catch (e) { return { ok: false, reason: "write_failed" }; }
    }

    return {
      key: key,
      list: function () { return readAll(); },
      enqueue: function (entry) {
        var items = readAll();
        var existing = items.filter(function (x) {
          return x.proposalId === entry.proposalId || x.mutationId === entry.mutationId;
        })[0];
        if (existing) return { ok: true, idempotent: true, item: existing };
        var saved = {
          mutationId: String(entry.mutationId),
          proposalId: String(entry.proposalId),
          baseRoomRevision: entry.baseRoomRevision,
          roomId: rid,
          accountKey: acct,
          proposal: entry.proposal,
          state: "pending",
          createdAt: entry.createdAt || new Date().toISOString(),
          lastError: null
        };
        items.push(saved);
        var w = writeAll(items);
        if (!w.ok) return { ok: false, error: C.err("storage_failed", "待同步队列写入失败", true) };
        return { ok: true, idempotent: false, item: saved };
      },
      updateState: function (mutationId, nextState, lastError) {
        var items = readAll();
        var found = false;
        items.forEach(function (x) {
          if (x.mutationId === mutationId) {
            x.state = nextState;
            x.lastError = lastError || null;
            found = true;
          }
        });
        if (!found) return { ok: false };
        return writeAll(items);
      },
      remove: function (mutationId) {
        var items = readAll().filter(function (x) { return x.mutationId !== mutationId; });
        return writeAll(items);
      },
      clear: function () {
        if (storage && typeof storage.removeItem === "function") { storage.removeItem(key); return true; }
        return false;
      }
    };
  }

  return {
    createSyncLoop: createSyncLoop,
    createOfflineDraft: createOfflineDraft,
    createPersistentOutbox: createPersistentOutbox,
    BASE_INTERVAL_MS: BASE_INTERVAL_MS,
    MAX_INTERVAL_MS: MAX_INTERVAL_MS,
    TRANSPORT_NOTE: "HTTP 增量轮询（前台）；WebSocket 未实现，禁止宣称实时同步"
  };
});
