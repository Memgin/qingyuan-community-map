/* =====================================================================
   QY Aero Shell —— 主界面壳逻辑（视图切换 / 用户胶囊 / 登录态同步 / 返回）
   依赖同页面先加载的 app.js 暴露的全局：state、map、guideMap、openAuth、
   updateAuthUI、loadMaps、showToast 等（均以 typeof 守护，缺失时降级不报错）
   ===================================================================== */
(function () {
  "use strict";

  var doc = document;
  var body = doc.body;
  var VIEWS = ["home", "map", "hot", "recent", "all", "guide", "private"];
  var view = "home";
  var lastPrivateFetch = 0;

  function byId(id) { return doc.getElementById(id); }
  function hasState() { try { return typeof state !== "undefined" && !!state; } catch (e) { return false; } }
  function currentUser() {
    try {
      if (hasState() && state.currentUser) return state.currentUser;
    } catch (e) { }
    return null;
  }
  function toast(msg) {
    try {
      if (typeof showToast === "function") { showToast(msg); return; }
    } catch (e) { }
  }
  function openAuthSafely() {
    try {
      if (typeof openAuth === "function") { openAuth(); return; }
    } catch (e) { }
    var b = byId("authButton");
    if (b) b.click();
  }
  function notifyNative(method, a, b) {
    try {
      if (window.Android && typeof window.Android[method] === "function") {
        window.Android[method](a == null ? "" : String(a), b == null ? "" : String(b));
      }
    } catch (e) { }
  }

  /* ------------------------------------------------------------------ */
  /* 视图切换                                                            */
  /* ------------------------------------------------------------------ */
  function resizeMap() {
    [40, 280].forEach(function (t) {
      setTimeout(function () {
        try { if (typeof map !== "undefined" && map && map.resize) map.resize(); } catch (e) { }
      }, t);
    });
  }
  function resizeGuide() {
    setTimeout(function () {
      try { if (typeof guideMap !== "undefined" && guideMap && guideMap.resize) guideMap.resize(); } catch (e) { }
    }, 60);
  }
  /* 向导页切回前台：让 app.js 在可见容器里补绘 / 重绘路线并校正尺寸（防空白地图） */
  function refreshGuideRoute() {
    try {
      if (typeof window.QYGuideMapRefresh === "function") window.QYGuideMapRefresh();
    } catch (e) { }
  }
  /* Lumina 3D 形象只在「Lumina 推荐」视图可见时才运行渲染与动画，其余视图暂停以省电、提速切换 */
  function setGuideSpin(on) {
    try {
      if (window.QYLuminaStreet && typeof window.QYLuminaStreet.setActive === "function") {
        window.QYLuminaStreet.setActive(!!on);
      }
    } catch (e) { }
    var m = byId("ipModel");
    if (!m) return;
    try {
      if (on) {
        m.setAttribute("auto-rotate", "");
        if ("autoRotate" in m) m.autoRotate = true;
      } else {
        m.removeAttribute("auto-rotate");
        if ("autoRotate" in m) m.autoRotate = false;
      }
    } catch (e) { }
  }
  function fetchPrivateIfNeeded() {
    if (!currentUser()) return;
    if (Date.now() - lastPrivateFetch < 12000) return;
    lastPrivateFetch = Date.now();
    try {
      if (typeof loadMaps === "function") {
        var p = loadMaps();
        if (p && p.catch) p.catch(function () { });
      }
    } catch (e) { }
  }

  function applyView(next) {
    if (VIEWS.indexOf(next) < 0) next = "home";
    if (next === "private" && !currentUser()) {
      toast("登录后即可使用私人地图");
      openAuthSafely();
      notifyNative("onViewChange", view, ""); // 让原生导航回退到当前实际视图
      return false;
    }
    // 切换底部主视图时自动关闭仍覆盖在顶层的详情页/灯箱/模态框，避免遮挡新页面
    try {
      var openDp = byId("detailPanel");
      if (openDp && !openDp.hidden) {
        var closeDp = byId("closeDetailButton");
        if (closeDp) closeDp.click(); else openDp.hidden = true;
      }
      var openLb = byId("photoLightbox");
      if (openLb && !openLb.hidden) {
        var closeLb = byId("closeLightboxButton");
        if (closeLb) closeLb.click(); else openLb.hidden = true;
      }
      var openModals = doc.querySelectorAll(".modal-backdrop:not([hidden])");
      for (var mi = 0; mi < openModals.length; mi++) {
        var mClose = openModals[mi].querySelector(".close-button");
        if (mClose) mClose.click(); else openModals[mi].hidden = true;
      }
      if (next !== "private" && window.QYPrivateUI && typeof window.QYPrivateUI.closeAll === "function") {
        window.QYPrivateUI.closeAll();
      }
    } catch (e) { }
    view = next;
    body.setAttribute("data-qy-view", next);
    try { window.scrollTo(0, 0); } catch (e) { }
    setGuideSpin(next === "guide");
    if (next === "map") {
      try {
        if (window.QYPrivacyMap && typeof window.QYPrivacyMap.ensureMapReady === "function") {
          window.QYPrivacyMap.ensureMapReady({ promptIfUnset: true, promptIfExplicitTap: false })
            .then(function () { resizeMap(); })
            .catch(function () { });
        }
      } catch (e) { }
      resizeMap();
    }
    if (next === "guide") {
      refreshGuideRoute();
      try {
        if (window.QYPrivacyMap && window.QYPrivacyMap.hasConsent && window.QYPrivacyMap.hasConsent()) {
          window.QYPrivacyMap.ensureMapReady({ promptIfUnset: false }).then(function () { resizeGuide(); refreshGuideRoute(); }).catch(function () { });
        }
      } catch (e) { }
      resizeGuide();
    }
    if (next === "home") {
      try { if (window.QYViews && typeof window.QYViews.renderHomeFeed === "function") window.QYViews.renderHomeFeed(false); } catch (e) { }
    }
    if (next === "private") fetchPrivateIfNeeded();
    if (next === "recent" || next === "all") {
      try { if (window.QYViews && typeof window.QYViews.show === "function") window.QYViews.show(next); } catch (e) { }
    }
    notifyNative("onViewChange", next, "");
    return true;
  }

  /* ------------------------------------------------------------------ */
  /* 分享：优先调用原生系统分享面板，其次 Web Share / 剪贴板降级          */
  /* ------------------------------------------------------------------ */
  var SHARE_URL = "https://qymap.pages.dev/";
  var SHARE_TITLE = "清远社区共享地图";
  var SHARE_TEXT = "我在用「清远社区共享地图」发现清远值得去的好地方，推荐给你：" + SHARE_URL;
  function copyFallback() {
    try {
      var ta = doc.createElement("textarea");
      ta.value = SHARE_TEXT;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      doc.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = false;
      try { ok = doc.execCommand("copy"); } catch (e) { }
      if (ta.parentNode) ta.parentNode.removeChild(ta);
      toast(ok ? "分享文案已复制，去粘贴给好友吧" : "分享失败，请手动分享本页面");
    } catch (e) {
      toast("分享失败，请手动分享本页面");
    }
  }
  function shareApp() {
    if (window.QYShareSheet && typeof window.QYShareSheet.open === "function") {
      try {
        window.QYShareSheet.open({
          mode: "map",
          title: SHARE_TITLE,
          url: SHARE_URL,
          text: SHARE_TEXT
        });
        return;
      } catch (e) { }
    }
    var handled = false;
    try {
      if (window.Android && typeof window.Android.shareText === "function") {
        window.Android.shareText(SHARE_TITLE, SHARE_TEXT);
        handled = true;
      }
    } catch (e) { }
    if (!handled) {
      try {
        if (navigator.share) {
          navigator.share({ title: SHARE_TITLE, text: SHARE_TEXT, url: SHARE_URL }).catch(function () { });
          handled = true;
        }
      } catch (e) { }
    }
    if (!handled) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(SHARE_TEXT).then(function () {
            toast("分享文案已复制，去粘贴给好友吧");
          }, copyFallback);
        } else {
          copyFallback();
        }
      } catch (e) { copyFallback(); }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 用户胶囊                                                            */
  /* ------------------------------------------------------------------ */
  var menuOpen = false;
  function closeUserMenu() {
    var m = byId("qyUserMenu");
    if (m) m.hidden = true;
    menuOpen = false;
  }
  function openUserMenu() {
    var m = byId("qyUserMenu");
    if (!m) return;
    m.hidden = false;
    menuOpen = true;
  }
  function syncUserUI() {
    var u = currentUser();
    var nameEl = byId("qyUserName");
    var subEl = byId("qyUserSub");
    var avatarEl = byId("qyAvatar");
    if (!nameEl) return;

    if (u) {
      nameEl.textContent = u.nickname || u.username || "社区成员";
      if (subEl) subEl.textContent = "社区成员 · 点击查看资料";
      if (avatarEl) {
        if (u.avatar_url) {
          var url = String(u.avatar_url).replace(/"/g, "&quot;");
          avatarEl.innerHTML = '<img alt="" src="' + url + '">';
        } else {
          avatarEl.textContent = (String(u.nickname || u.username || "清").trim().slice(0, 1)) || "清";
        }
      }
    } else {
      nameEl.textContent = "登录 / 注册";
      if (subEl) subEl.textContent = "登录后可收藏 · 创建私人地图";
      if (avatarEl) {
        avatarEl.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 12a4.6 4.6 0 1 0-4.6-4.6A4.6 4.6 0 0 0 12 12Zm0 2.1c-4.2 0-7.6 2.2-7.6 4.9V20h15.2v-1c0-2.7-3.4-4.9-7.6-4.9Z"/></svg>';
      }
      if (view === "private") applyView("home");
      closeUserMenu();
    }
    var mySpotsBtn = byId("mySpotsButton");
    if (mySpotsBtn) mySpotsBtn.hidden = !u;
    notifyNative("setAuthState", u ? "1" : "0", u ? (u.nickname || u.username || "") : "");
  }

  /* ------------------------------------------------------------------ */
  /* 返回键（原生通过 evaluateJavascript 调用 QYShell.handleBack）        */
  /* ------------------------------------------------------------------ */
  function handleBack() {
    var privMask = byId("qyPrivacyMask");
    if (privMask && !privMask.hidden) {
      var denyBtn = byId("qyPrivacyDenyBtn");
      if (denyBtn) denyBtn.click(); else privMask.hidden = true;
      return true;
    }
    var pzOpen = false;
    try { if (window.QYShareSheet && typeof window.QYShareSheet.isOpen === "function" && window.QYShareSheet.isOpen()) { window.QYShareSheet.close(); return true; } } catch (e) { }
    try { if (window.QYPrivateUI && typeof window.QYPrivateUI.handleBack === "function" && window.QYPrivateUI.handleBack()) return true; } catch (e) { }
    try { if (window.QYTheme && typeof window.QYTheme.isOpen === "function") pzOpen = window.QYTheme.isOpen(); } catch (e) { }
    if (pzOpen) {
      try { window.QYTheme.close(); } catch (e) { var pz = byId("qyPzMask"); if (pz) pz.hidden = true; }
      return true;
    }
    var menu = byId("qyUserMenu");
    if (menu && !menu.hidden) { closeUserMenu(); return true; }

    var modal = doc.querySelector(".modal-backdrop:not([hidden])");
    if (modal) {
      var closeBtn = modal.querySelector(".close-button");
      if (closeBtn) { closeBtn.click(); return true; }
      modal.hidden = true;
      return true;
    }
    var lb = byId("photoLightbox");
    if (lb && !lb.hidden) {
      var lc = byId("closeLightboxButton");
      if (lc) lc.click(); else lb.hidden = true;
      return true;
    }
    var dp = byId("detailPanel");
    if (dp && !dp.hidden) {
      var cb = byId("closeDetailButton");
      if (cb) cb.click(); else dp.hidden = true;
      return true;
    }
    var re = byId("routeEditorPanel");
    if (re && !re.hidden) {
      var rc = byId("closeRouteEditorButton");
      if (rc) rc.click(); else re.hidden = true;
      return true;
    }
    if (view === "map") { applyView("home"); return true; }
    // 「最近加入 / 全部地点」是热门页的子视图：返回时回到热门地点列表
    if (view === "recent" || view === "all") { applyView("hot"); return true; }
    if (view !== "home") { applyView("home"); return true; }
    return false;
  }

  /* ------------------------------------------------------------------ */
  /* 事件绑定                                                            */
  /* ------------------------------------------------------------------ */
  function bind() {
    var chip = byId("qyUserChip");
    if (chip) {
      chip.addEventListener("click", function () {
        if (!currentUser()) { openAuthSafely(); return; }
        if (menuOpen) closeUserMenu(); else openUserMenu();
      });
    }
    var shareBtn = byId("qyShareBtn");
    if (shareBtn) {
      shareBtn.addEventListener("click", function () { shareApp(); });
    }
    var themeBtn = byId("qyThemeBtn");
    if (themeBtn) {
      themeBtn.addEventListener("click", function () {
        closeUserMenu();
        try { if (window.QYTheme && window.QYTheme.open) window.QYTheme.open(); } catch (e) { }
      });
    }
    var mp = byId("qyMenuProfile");
    if (mp) {
      mp.addEventListener("click", function () {
        closeUserMenu();
        var sb = byId("settingsButton");
        if (sb) sb.click();
      });
    }
    var msub = byId("qyMenuSubmissions");
    if (msub) {
      msub.addEventListener("click", function () {
        closeUserMenu();
        applyView("hot");
        var msb = byId("mySpotsButton");
        if (msb) {
          msb.hidden = false;
          if (!msb.classList.contains("is-active")) msb.click();
        }
      });
    }
    var mpr = byId("qyMenuPrivate");
    if (mpr) {
      mpr.addEventListener("click", function () {
        closeUserMenu();
        applyView("private");
      });
    }
    var mlo = byId("qyMenuLogout");
    if (mlo) {
      mlo.addEventListener("click", function () {
        closeUserMenu();
        var ab = byId("authButton");
        if (ab) ab.click();
      });
    }
    var hero = byId("qyHeroEnter");
    if (hero) {
      hero.addEventListener("click", function () { applyView("map"); });
      hero.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " " || e.keyCode === 13 || e.keyCode === 32) {
          e.preventDefault();
          applyView("map");
        }
      });
    }
    var sos = byId("qyQuickSos");
    if (sos) {
      sos.addEventListener("click", function () {
        var eb = byId("emergencyButton");
        if (eb) eb.click();
      });
    }
    var homeSearch = byId("qyHomeSearchBtn");
    if (homeSearch) {
      homeSearch.addEventListener("click", function () {
        applyView("hot");
        setTimeout(function () {
          var inp = byId("searchInput");
          if (inp) {
            try { inp.focus(); } catch (e) { }
          }
        }, 120);
      });
    }
    var homeFeaturedMore = byId("qyHomeFeaturedMore");
    if (homeFeaturedMore) {
      homeFeaturedMore.addEventListener("click", function () {
        var cat = "all";
        try { if (window.QYViews && typeof window.QYViews.getHomeCategory === "function") cat = window.QYViews.getHomeCategory() || "all"; } catch (e) { }
        if (cat && cat !== "all") {
          applyView("all");
          try { if (window.QYViews && typeof window.QYViews.show === "function") window.QYViews.show("all", cat); } catch (e) { }
        } else {
          applyView("hot");
        }
      });
    }
    var homeRecentMore = byId("qyHomeRecentMore");
    if (homeRecentMore) {
      homeRecentMore.addEventListener("click", function () { applyView("recent"); });
    }
    var back = byId("qyMapBack");
    if (back) {
      back.addEventListener("click", function () { applyView("home"); });
    }
    /* 热门页玻璃按钮：最近加入 / 全部地点（站内视图，不整页跳转） */
    var recentBtn = byId("qyRecentBtn");
    if (recentBtn) recentBtn.addEventListener("click", function () { applyView("recent"); });
    var allBtn = byId("qyAllBtn");
    if (allBtn) allBtn.addEventListener("click", function () { applyView("all"); });
    var browseBack = byId("qyBrowseBack");
    if (browseBack) browseBack.addEventListener("click", function () { applyView("hot"); });
    var browseAll = byId("qyBrowseAllBtn");
    if (browseAll) browseAll.addEventListener("click", function () { applyView("all"); });
    // 兼容旧链接（recent.html / all.html）：一律留在主界面内切换视图
    doc.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href="recent.html"], a[href="all.html"]') : null;
      if (!a) return;
      e.preventDefault();
      applyView(/recent/i.test(a.getAttribute("href") || "") ? "recent" : "all");
    }, true);
    doc.addEventListener("click", function (e) {
      if (!menuOpen) return;
      var menu = byId("qyUserMenu");
      var c = byId("qyUserChip");
      if (menu && !menu.hidden && !menu.contains(e.target) && !(c && c.contains(e.target))) {
        closeUserMenu();
      }
    }, true);
  }

  /* ------------------------------------------------------------------ */
  /* 拦截 updateAuthUI：登录/登出/资料变更后同步用户胶囊与原生 tab5       */
  /* ------------------------------------------------------------------ */
  function hookAuth() {
    try {
      if (typeof updateAuthUI === "function") {
        var orig = updateAuthUI;
        updateAuthUI = function () {
          var r = orig.apply(this, arguments);
          syncUserUI();
          return r;
        };
      }
    } catch (e) { }
    var ab = byId("authButton");
    if (ab && window.MutationObserver) {
      try {
        new MutationObserver(function () { syncUserUI(); })
          .observe(ab, { childList: true, characterData: true, subtree: true });
      } catch (e) { }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 开屏加载：内容就绪后再揭开页面（配合原生启动屏，避免闪出旧版首页）    */
  /* ------------------------------------------------------------------ */
  var booted = false;
  function finishBoot() {
    if (booted) return;
    booted = true;
    try { body.classList.remove("qy-booting"); } catch (e) { }
    try {
      if (window.Android && typeof window.Android.pageReady === "function") window.Android.pageReady();
    } catch (e) { }
  }
  function contentReady() {
    try {
      if (hasState() && (Number(state.total) > 0 || state.spots.length > 0)) return true;
    } catch (e) { }
    return doc.querySelectorAll("#spotList .spot-card").length > 0;
  }
  function revealWhenReady() {
    var start = Date.now();
    var timer = setInterval(function () {
      if (!contentReady() && Date.now() - start < 2600) return;
      clearInterval(timer);
      var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
      raf(function () { raf(finishBoot); });
    }, 60);
  }

  /* ------------------------------------------------------------------ */
  /* 初始化                                                              */
  /* ------------------------------------------------------------------ */
  function init() {
    bind();
    hookAuth();
    syncUserUI();
    // 支持 index.html?view=recent|all|hot|guide 直达（旧版 all.html / recent.html 兼容跳转用）
    var startView = "home";
    try {
      var q = new URLSearchParams(location.search).get("view");
      if (q && (q === "recent" || q === "all" || q === "hot" || q === "guide")) startView = q;
    } catch (e) { }
    applyView(startView);
    setGuideSpin(false);
    revealWhenReady();
  }

  window.QYShell = {
    go: function (v) { return applyView(v) ? "ok" : "denied"; },
    handleBack: handleBack,
    back: handleBack,
    view: function () { return view; },
    refreshAuth: syncUserUI,
    share: shareApp
  };

  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", init);
  else init();
})();
