/* =====================================================================
   QY Privacy & Lazy AMap Loader —— 地图隐私合规告知、按需加载与资源释放
   遵循《个人信息保护法》与高德地图 SDK/JS API 隐私合规要求：
   1. 用户同意前：绝不加载 webapi.amap.com 脚本、绝不初始化地图、绝不申请定位。
   2. 拒绝授权后：不阻塞应用使用，可正常浏览热门地点、全部地点、搜索、查看详情与点评。
   3. 随时可管理：支持在个性化设置或地图占位页一键开启或撤回授权（撤回后立即销毁地图实例并停止定位）。
   4. 并发与弱网保护：共享 Promise 锁，12 秒加载超时自动提示原因、提供重试与切列表入口，重试前清理旧脚本标签。
   ===================================================================== */
(function () {
  "use strict";

  var CONSENT_KEY = "qy_amap_privacy_v1";
  var CONSENT_VERSION = "2026-12-v1";
  var AMAP_SECURITY_CODE = "";
  var AMAP_SCRIPT_URL = "https://webapi.amap.com/maps?v=2.0&key=&plugin=AMap.Geolocation,AMap.PlaceSearch,AMap.Geocoder,AMap.Driving";
  var LOAD_TIMEOUT_MS = 12000;

  var scriptLoadingPromise = null;
  var mapInitState = "idle"; // idle | loading | ready | error | denied
  var lastErrorReason = "";
  var listeners = [];
  var pendingConsentResolvers = [];

  function readConsentRecord() {
    try {
      var raw = localStorage.getItem(CONSENT_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== CONSENT_VERSION) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function writeConsentRecord(status) {
    var rec = {
      version: CONSENT_VERSION,
      status: status, // "granted" | "denied"
      updatedAt: new Date().toISOString()
    };
    try {
      localStorage.setItem(CONSENT_KEY, JSON.stringify(rec));
    } catch (e) { }
    try {
      if (window.Android && typeof window.Android.setMapPrivacyAccepted === "function") {
        window.Android.setMapPrivacyAccepted(status === "granted");
      }
    } catch (e) { }
    notifyStateChange();
    return rec;
  }

  function getConsentStatus() {
    var rec = readConsentRecord();
    return rec ? rec.status : "unset";
  }

  function hasConsent() {
    return getConsentStatus() === "granted";
  }

  function notifyStateChange() {
    var snap = {
      consent: getConsentStatus(),
      mapState: mapInitState,
      error: lastErrorReason
    };
    renderMapOverlay(snap);
    syncSettingsPrivacyUI(snap);
    listeners.slice().forEach(function (fn) {
      try { fn(snap); } catch (e) { }
    });
  }

  function injectStyles() {
    if (document.getElementById("qyPrivacyStyles")) return;
    var style = document.createElement("style");
    style.id = "qyPrivacyStyles";
    style.textContent = [
      ".qy-privacy-mask{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(12,20,32,.46);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)}",
      ".qy-privacy-mask[hidden]{display:none!important}",
      ".qy-privacy-card{width:100%;max-width:400px;border-radius:24px;padding:22px 20px 18px;background:linear-gradient(160deg,rgba(255,255,255,.95),rgba(235,245,255,.90));border:1px solid rgba(255,255,255,.95);box-shadow:0 24px 56px rgba(12,35,68,.28);color:#122b48}",
      "html[data-qy-dark='1'] .qy-privacy-card{background:linear-gradient(160deg,rgba(24,32,44,.95),rgba(16,22,32,.92));border-color:rgba(255,255,255,.18);color:#f2f7ff}",
      ".qy-privacy-card h3{margin:0 0 10px;font-size:18px;line-height:1.35}",
      ".qy-privacy-body{font-size:13px;line-height:1.68;color:#3d5775;max-height:52vh;overflow-y:auto;margin-bottom:16px}",
      "html[data-qy-dark='1'] .qy-privacy-body{color:#c6d6ea}",
      ".qy-privacy-body p{margin:0 0 8px}",
      ".qy-privacy-body ul{margin:6px 0 10px;padding-left:18px}",
      ".qy-privacy-body a{color:#1f6fd0;text-decoration:underline}",
      "html[data-qy-dark='1'] .qy-privacy-body a{color:#7cc0ff}",
      ".qy-privacy-actions{display:flex;gap:10px}",
      ".qy-privacy-btn{flex:1;border-radius:14px;padding:11px 10px;font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer;border:1px solid rgba(24,78,140,.18);background:rgba(255,255,255,.78);color:#2c4866}",
      "html[data-qy-dark='1'] .qy-privacy-btn{background:rgba(255,255,255,.10);border-color:rgba(255,255,255,.18);color:#dce8f8}",
      ".qy-privacy-btn.primary{border:none;color:#fff;background:linear-gradient(135deg,#4ea8ff,#1f6fd0);box-shadow:0 8px 20px rgba(31,111,208,.30)}",
      ".qy-map-state-overlay{position:absolute;inset:0;z-index:25;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px 24px 110px;text-align:center;background:linear-gradient(165deg,rgba(232,243,254,.94),rgba(244,249,255,.92));color:#122b48}",
      "html[data-qy-dark='1'] .qy-map-state-overlay{background:linear-gradient(165deg,rgba(16,22,32,.94),rgba(22,30,42,.92));color:#eef5ff}",
      ".qy-map-state-overlay[hidden]{display:none!important}",
      ".qy-map-state-box{max-width:340px;padding:22px 20px;border-radius:22px;background:rgba(255,255,255,.82);border:1px solid rgba(255,255,255,.92);box-shadow:0 16px 38px rgba(18,43,72,.14);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px)}",
      "html[data-qy-dark='1'] .qy-map-state-box{background:rgba(24,32,44,.82);border-color:rgba(255,255,255,.15)}",
      ".qy-map-state-box h4{margin:6px 0 8px;font-size:17px}",
      ".qy-map-state-box p{margin:0 0 14px;font-size:13px;line-height:1.6;color:#526e8c}",
      "html[data-qy-dark='1'] .qy-map-state-box p{color:#b8cbe2}",
      ".qy-map-state-btns{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}",
      ".qy-cache-banner{margin:0 0 10px;padding:8px 12px;border-radius:12px;font-size:12px;line-height:1.5;background:rgba(255,244,214,.88);border:1px solid rgba(217,155,38,.35);color:#7a4f08;display:flex;align-items:center;justify-content:space-between;gap:8px}",
      "html[data-qy-dark='1'] .qy-cache-banner{background:rgba(78,56,16,.68);border-color:rgba(245,184,65,.35);color:#ffe4a3}",
      ".qy-cache-banner[hidden]{display:none!important}",
      ".qy-cache-retry{border:none;border-radius:8px;padding:4px 10px;font-size:12px;font-weight:600;background:#d9822b;color:#fff;cursor:pointer;flex:none}"
    ].join("\n");
    document.head.appendChild(style);
  }

  function ensurePrivacyDialog() {
    injectStyles();
    var mask = document.getElementById("qyPrivacyMask");
    if (mask) return mask;
    mask = document.createElement("div");
    mask.id = "qyPrivacyMask";
    mask.className = "qy-privacy-mask";
    mask.hidden = true;
    mask.innerHTML = [
      '<section class="qy-privacy-card" role="dialog" aria-modal="true" aria-labelledby="qyPrivacyTitle">',
      '  <h3 id="qyPrivacyTitle">地图与定位服务隐私说明</h3>',
      '  <div class="qy-privacy-body">',
      '    <p>欢迎使用<strong>清远社区共享地图</strong>。为了向您提供实时地图浏览、地点搜索、路线规划及周边设施查询功能，本应用集成了第三方地图服务：</p>',
      '    <ul>',
      '      <li><strong>服务提供方</strong>：高德软件有限公司（高德地图 Web JS API 2.0）</li>',
      '      <li><strong>处理的数据范围</strong>：在加载地图组件时需连接高德服务器获取地图瓦片与地理编码；仅在您主动点击「定位」或「应急定位」按钮并授予系统定位权限后，才会读取您的经纬度位置信息。</li>',
      '      <li><strong>隐私权政策</strong>：<a href="https://lbs.amap.com/pages/privacy/" target="_blank" rel="noopener">《高德地图开放平台隐私权政策》</a></li>',
      '    </ul>',
      '    <p>若您选择<strong>暂不同意</strong>，我们将不会加载高德地图脚本或请求定位权限，您仍可正常浏览「热门地点 / 全部地点」公开列表、搜索、查看地点详情及使用离线「Lumina 同行」模块。您可随时在右上角「个性化」面板底部开启或撤回授权。</p>',
      '  </div>',
      '  <div class="qy-privacy-actions">',
      '    <button type="button" class="qy-privacy-btn" id="qyPrivacyDenyBtn">暂不同意（仅看列表）</button>',
      '    <button type="button" class="qy-privacy-btn primary" id="qyPrivacyAcceptBtn">同意并启用地图</button>',
      '  </div>',
      '</section>'
    ].join("");
    document.body.appendChild(mask);

    document.getElementById("qyPrivacyAcceptBtn").addEventListener("click", function () {
      mask.hidden = true;
      setChromeForDialog(false);
      acceptConsent();
    });
    document.getElementById("qyPrivacyDenyBtn").addEventListener("click", function () {
      mask.hidden = true;
      setChromeForDialog(false);
      denyConsent(false);
    });
    return mask;
  }

  function setChromeForDialog(hidden) {
    try {
      var pzMask = document.getElementById("qyPzMask");
      if (!hidden && pzMask && !pzMask.hidden) return; // 个性化面板仍打开时不恢复底栏
      if (window.Android && typeof window.Android.setChromeHidden === "function") {
        window.Android.setChromeHidden(Boolean(hidden));
      }
    } catch (e) { }
  }

  function promptConsent() {
    return new Promise(function (resolve) {
      pendingConsentResolvers.push(resolve);
      var mask = ensurePrivacyDialog();
      mask.hidden = false;
      setChromeForDialog(true);
    });
  }

  function flushConsentResolvers(granted) {
    var list = pendingConsentResolvers.splice(0);
    list.forEach(function (fn) {
      try { fn(granted); } catch (e) { }
    });
  }

  function removeAmapScripts() {
    var scripts = document.querySelectorAll('script[data-qy-amap="1"]');
    for (var i = 0; i < scripts.length; i++) {
      if (scripts[i].parentNode) scripts[i].parentNode.removeChild(scripts[i]);
    }
  }

  function loadAmapScriptOnce() {
    if (!hasConsent()) {
      return Promise.reject(new Error("用户尚未同意地图隐私说明"));
    }
    if (typeof window.AMap !== "undefined" && window.AMap && typeof window.AMap.Map === "function") {
      mapInitState = "ready";
      lastErrorReason = "";
      notifyStateChange();
      return Promise.resolve(window.AMap);
    }
    if (scriptLoadingPromise) return scriptLoadingPromise;

    mapInitState = "loading";
    lastErrorReason = "";
    notifyStateChange();

    scriptLoadingPromise = new Promise(function (resolve, reject) {
      window._AMapSecurityConfig = { securityJsCode: AMAP_SECURITY_CODE };
      removeAmapScripts();

      var done = false;
      var script = document.createElement("script");
      script.src = AMAP_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.setAttribute("data-qy-amap", "1");

      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        scriptLoadingPromise = null;
        removeAmapScripts();
        mapInitState = "error";
        lastErrorReason = "地图服务连接超时，请检查网络后重试";
        notifyStateChange();
        reject(new Error(lastErrorReason));
      }, LOAD_TIMEOUT_MS);

      script.onload = function () {
        if (done) return;
        clearTimeout(timer);
        if (!hasConsent()) {
          done = true;
          scriptLoadingPromise = null;
          mapInitState = "denied";
          notifyStateChange();
          reject(new Error("地图隐私授权已撤回"));
          return;
        }
        if (typeof window.AMap !== "undefined" && window.AMap && typeof window.AMap.Map === "function") {
          done = true;
          scriptLoadingPromise = null;
          mapInitState = "ready";
          lastErrorReason = "";
          notifyStateChange();
          resolve(window.AMap);
        } else {
          done = true;
          scriptLoadingPromise = null;
          mapInitState = "error";
          lastErrorReason = "地图脚本返回异常（AMap 未就绪）";
          notifyStateChange();
          reject(new Error(lastErrorReason));
        }
      };

      script.onerror = function () {
        if (done) return;
        clearTimeout(timer);
        done = true;
        scriptLoadingPromise = null;
        removeAmapScripts();
        mapInitState = "error";
        lastErrorReason = navigator.onLine === false
          ? "当前处于断网状态，无法加载高德在线地图"
          : "高德地图脚本加载失败，请检查网络连接后重试";
        notifyStateChange();
        reject(new Error(lastErrorReason));
      };

      document.head.appendChild(script);
    });

    return scriptLoadingPromise;
  }

  function acceptConsent() {
    writeConsentRecord("granted");
    flushConsentResolvers(true);
    return ensureMapReady({ promptIfUnset: false });
  }

  function denyConsent(isRevoke) {
    scriptLoadingPromise = null;
    mapInitState = "denied";
    lastErrorReason = "";
    writeConsentRecord("denied");
    flushConsentResolvers(false);
    if (typeof window.QYTeardownMaps === "function") {
      try { window.QYTeardownMaps(); } catch (e) { }
    }
    if (isRevoke) {
      try {
        if (typeof window.showToast === "function") {
          window.showToast("已撤回地图授权并释放地图与定位资源");
        }
      } catch (e) { }
    }
  }

  /**
   * 确保地图已获授权且高德脚本与主地图实例已初始化。
   * @param {Object} opts { promptIfUnset: boolean }
   */
  function ensureMapReady(opts) {
    opts = opts || {};
    var status = getConsentStatus();
    if (status === "unset") {
      if (opts.promptIfUnset === false) {
        return Promise.reject(new Error("未授权地图服务"));
      }
      return promptConsent().then(function (granted) {
        if (!granted) throw new Error("未同意地图隐私说明");
        return ensureMapReady({ promptIfUnset: false });
      });
    }
    if (status === "denied") {
      mapInitState = "denied";
      notifyStateChange();
      if (opts.promptIfExplicitTap) {
        return promptConsent().then(function (granted) {
          if (!granted) throw new Error("未同意地图隐私说明");
          return ensureMapReady({ promptIfUnset: false });
        });
      }
      return Promise.reject(new Error("已拒绝地图服务授权"));
    }
    return loadAmapScriptOnce().then(function (AMap) {
      if (typeof window.QYInitMainMap === "function") {
        window.QYInitMainMap();
      }
      return AMap;
    });
  }

  function ensureMapOverlayDOM() {
    injectStyles();
    var panel = document.querySelector(".map-panel");
    if (!panel) return null;
    var overlay = document.getElementById("qyMapStateOverlay");
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.id = "qyMapStateOverlay";
    overlay.className = "qy-map-state-overlay";
    overlay.hidden = true;
    panel.appendChild(overlay);
    overlay.addEventListener("click", function (e) {
      var act = e.target && e.target.getAttribute ? e.target.getAttribute("data-map-act") : null;
      if (!act) return;
      if (act === "consent") {
        promptConsent();
      } else if (act === "retry") {
        ensureMapReady({ promptIfUnset: true }).catch(function () { });
      } else if (act === "list") {
        if (window.QYShell && typeof window.QYShell.go === "function") {
          window.QYShell.go("hot");
        }
      }
    });
    return overlay;
  }

  function renderMapOverlay(snap) {
    var overlay = ensureMapOverlayDOM();
    if (!overlay) return;
    if (snap.consent === "granted" && snap.mapState === "ready") {
      overlay.hidden = true;
      overlay.innerHTML = "";
      return;
    }
    overlay.hidden = false;
    if (snap.consent !== "granted") {
      overlay.innerHTML = [
        '<div class="qy-map-state-box">',
        '  <div style="font-size:34px">🗺️</div>',
        '  <h4>实时地图尚未启用</h4>',
        '  <p>启用高德在线地图前需先获得您的隐私授权。不开启地图时，您依然可以完整浏览热门地点、搜索与点评。</p>',
        '  <div class="qy-map-state-btns">',
        '    <button type="button" class="qy-privacy-btn primary" data-map-act="consent">查看说明并开启地图</button>',
        '    <button type="button" class="qy-privacy-btn" data-map-act="list">浏览热门地点列表</button>',
        '  </div>',
        '</div>'
      ].join("");
      return;
    }
    if (snap.mapState === "loading") {
      overlay.innerHTML = [
        '<div class="qy-map-state-box">',
        '  <div style="font-size:30px">⏳</div>',
        '  <h4>正在加载清远实时地图…</h4>',
        '  <p>首次加载地图组件需要连接网络，请稍候。</p>',
        '</div>'
      ].join("");
      return;
    }
    if (snap.mapState === "error") {
      var msg = snap.error || "地图组件加载失败，请检查网络连接后重试。";
      overlay.innerHTML = [
        '<div class="qy-map-state-box">',
        '  <div style="font-size:34px">📡</div>',
        '  <h4>地图暂时无法加载</h4>',
        '  <p>' + String(msg).replace(/[&<>]/g, "") + '</p>',
        '  <div class="qy-map-state-btns">',
        '    <button type="button" class="qy-privacy-btn primary" data-map-act="retry">重试加载地图</button>',
        '    <button type="button" class="qy-privacy-btn" data-map-act="list">先看地点列表</button>',
        '  </div>',
        '</div>'
      ].join("");
      return;
    }
    overlay.innerHTML = [
      '<div class="qy-map-state-box">',
      '  <h4>点击加载实时地图</h4>',
      '  <div class="qy-map-state-btns">',
      '    <button type="button" class="qy-privacy-btn primary" data-map-act="retry">加载地图</button>',
      '    <button type="button" class="qy-privacy-btn" data-map-act="list">浏览地点列表</button>',
      '  </div>',
      '</div>'
    ].join("");
  }

  function injectSettingsPrivacySection() {
    var pzBody = document.querySelector("#qyPzPanel .qy-pz-body");
    var doneBtn = document.getElementById("qyPzDone");
    if (!pzBody || !doneBtn || document.getElementById("qyPzPrivacySec")) return;
    var sec = document.createElement("section");
    sec.className = "qy-pz-sec";
    sec.id = "qyPzPrivacySec";
    sec.innerHTML = [
      '<div class="qy-pz-sec-head"><h3>地图与隐私授权</h3><span class="qy-pz-badge" id="qyPzPrivacyBadge">未授权</span></div>',
      '<p style="margin:4px 0 10px;font-size:12.5px;line-height:1.6;opacity:.82">控制是否允许加载高德在线地图组件。撤回后将立即释放地图实例并停止定位，公开地点列表与离线模块不受影响。</p>',
      '<div style="display:flex;gap:8px;flex-wrap:wrap">',
      '  <button class="qy-pz-btn" id="qyPzPrivacyGrantBtn" type="button">同意并开启地图</button>',
      '  <button class="qy-pz-btn qy-pz-btn-ghost" id="qyPzPrivacyRevokeBtn" type="button">撤回地图授权</button>',
      '</div>'
    ].join("");
    pzBody.insertBefore(sec, doneBtn);
    document.getElementById("qyPzPrivacyGrantBtn").addEventListener("click", function () {
      acceptConsent().then(function () {
        try { if (typeof window.showToast === "function") window.showToast("已开启高德地图服务"); } catch (e) { }
      }).catch(function () { });
    });
    document.getElementById("qyPzPrivacyRevokeBtn").addEventListener("click", function () {
      denyConsent(true);
    });
  }

  function syncSettingsPrivacyUI(snap) {
    injectSettingsPrivacySection();
    var badge = document.getElementById("qyPzPrivacyBadge");
    var grantBtn = document.getElementById("qyPzPrivacyGrantBtn");
    var revokeBtn = document.getElementById("qyPzPrivacyRevokeBtn");
    if (!badge) return;
    var granted = snap.consent === "granted";
    badge.textContent = granted ? "已开启" : (snap.consent === "denied" ? "已拒绝" : "待确认");
    if (grantBtn) grantBtn.hidden = granted;
    if (revokeBtn) revokeBtn.hidden = !granted;
  }

  function initOnReady() {
    injectStyles();
    ensureMapOverlayDOM();
    injectSettingsPrivacySection();
    var status = getConsentStatus();
    if (status === "denied") {
      mapInitState = "denied";
    }
    try {
      if (window.Android && typeof window.Android.setMapPrivacyAccepted === "function") {
        window.Android.setMapPrivacyAccepted(status === "granted");
      }
    } catch (e) { }
    notifyStateChange();

    // 首次启动（尚未做选择）展示一次合规说明弹窗；已有选择记录时绝不每次切页重复弹窗
    if (status === "unset") {
      setTimeout(function () {
        if (getConsentStatus() === "unset") {
          promptConsent();
        }
      }, 520);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initOnReady);
  } else {
    initOnReady();
  }

  window.QYPrivacyMap = {
    hasConsent: hasConsent,
    getConsentStatus: getConsentStatus,
    promptConsent: promptConsent,
    acceptConsent: acceptConsent,
    revokeConsent: function () { denyConsent(true); },
    ensureMapReady: ensureMapReady,
    isMapReady: function () { return hasConsent() && typeof window.AMap !== "undefined" && mapInitState === "ready"; },
    onChange: function (fn) { if (typeof fn === "function") listeners.push(fn); }
  };
})();
