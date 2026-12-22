/*
 * native-bridge.js —— 原生通信桥统一转发层（R2 整改 + 第三轮扩展）
 *
 * App 侧优先通过 AndroidX WebKit 来源受限 WebMessage 通道（window.QyBridgeHost）
 * 与原生通信：内核只对许可来源（https://qymap.pages.dev 等）的 frame 注入通道对象，
 * 非可信来源与第三方子框架拿不到通道，从源头隔离消息。
 * 本脚本把页面既有调用方式 window.Android.xxx(a, b) 转发为通道 JSON 消息：
 *   { op: "方法名", a: "参数一", b: "参数二" }
 *
 * 第三轮扩展：口袋数据（storeGet / storeSet / setHomeSpots / getHomeSpots）、
 * 路线投屏（openRouteOnMap）、打开 Lumina 页（openLumina）、指定应用分享（shareTo）。
 * 来源受限通道是异步的，storeGet / getHomeSpots 改读原生在页面加载与数据变更时注入的
 * window.__qyStoreCache（同源缓存），保证既有同步调用方式不改动即可工作。
 *
 * 兼容性：极老 WebView 内核不支持 WEB_MESSAGE_LISTENER 时，原生会降级注入
 * 旧接口 window.Android（方法直接可调用）；此时本脚本不做任何事，行为与历史版本一致。
 */
(function () {
  "use strict";

  var OPS = [
    "shareText",
    "shareTo",
    "shareImage",
    "saveImage",
    "storeGet",
    "storeSet",
    "getHomeSpots",
    "setHomeSpots",
    "openRouteOnMap",
    "openLumina",
    "setChromeHidden",
    "setMapPrivacyAccepted",
    "saveTheme",
    "applyAndReload",
    "pageReady",
    "setAuthState",
    "onViewChange",
    "reloadMap"
  ];

  function cache() {
    if (!window.__qyStoreCache || typeof window.__qyStoreCache !== "object") window.__qyStoreCache = {};
    return window.__qyStoreCache;
  }

  function boot() {
    if (window.__qyNativeBridgeReady) return;
    var host = window.QyBridgeHost;
    if (!host || typeof host.postMessage !== "function") return;
    var api = {};
    OPS.forEach(function (m) {
      api[m] = function (a, b, c) {
        try {
          // storeSet：先同步更新本页缓存，再经通道让原生落盘（后续同页 storeGet 立即可读到新值）
          if (m === "storeSet") cache()[a == null ? "" : String(a)] = b == null ? "" : String(b);
          var msg = {
            op: m,
            a: a == null ? "" : String(a),
            b: b == null ? "" : String(b)
          };
          // shareTo(pkg, title, text) 有三个参数：第三个（正文）放进 c 字段一并转发
          if (c !== undefined && c !== null) msg.c = String(c);
          host.postMessage(JSON.stringify(msg));
        } catch (e) { /* 通道异常时静默丢弃，页面功能不因单次失败崩溃 */ }
      };
    });
    // 同步读取类桥方法：从原生注入的本地缓存取值（缺省回退 localStorage）
    api.storeGet = function (key) {
      var k = key == null ? "" : String(key);
      var c = cache();
      if (Object.prototype.hasOwnProperty.call(c, k)) return String(c[k] == null ? "" : c[k]);
      try { return localStorage.getItem(k) || ""; } catch (e) { return ""; }
    };
    api.getHomeSpots = function () {
      var c = cache();
      return c.home_spots ? String(c.home_spots) : "[]";
    };
    try {
      window.Android = api;
      window.__qyNativeBridgeReady = true;
    } catch (e) { /* 极端环境不可写时保持原状 */ }
  }

  boot();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
    window.addEventListener("load", boot);
  }
})();
