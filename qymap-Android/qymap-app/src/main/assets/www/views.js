/* =====================================================================
   QY Aero Views —— 站内「最近加入 / 全部地点」列表视图（毛玻璃风格）
   - 不再跳转 all.html / recent.html 整页刷新：作为主页壳的一个视图渲染，
     返回 / 系统返回键即时切回「热门地点」，不会闪出旧版首页
   - 数据与旧 all.js 一致：分页循环拉取 /api/spots 直到取满 total（60s 缓存）
   - 卡片复用主页实时地图的能力：点卡片 / 「点评」→ openSpotDetail（点评详情覆盖层），
     点地址 → 由 app.js 全局捕获后切到实时地图定位并复用原有图钉
   ===================================================================== */
(function () {
  "use strict";

  var API_BASE = "/api";
  var CACHE_TTL = 60000;

  var FALLBACK_CATEGORIES = {
    scenic: { label: "景点", color: "#6e8ca0", icon: "ph:mountains" },
    food: { label: "美食", color: "#c96f5e", icon: "ph:fork-knife" },
    shopping: { label: "商圈", color: "#a97f92", icon: "ph:storefront" },
    medical: { label: "医疗", color: "#7a9b84", icon: "ph:first-aid-kit" },
    school: { label: "学校", color: "#7d8bb5", icon: "ph:graduation-cap" },
    transit: { label: "车站", color: "#c9a063", icon: "ph:bus" }
  };

  var allSpots = [];
  var loadedAt = 0;
  var loading = null;
  var currentMode = "all";
  var currentFilter = "all";
  var bound = false;
  var errorText = "";

  function cats() {
    try { if (typeof categories !== "undefined" && categories && categories.food) return categories; } catch (e) { }
    return FALLBACK_CATEGORIES;
  }
  function catOf(key) {
    var map = cats();
    return map[key] || { label: key || "地点", color: "#2b7bd4", icon: "ph:map-pin" };
  }
  function filters() {
    var map = cats();
    var out = [{ key: "all", label: "全部", color: "#2b7bd4" }];
    Object.keys(FALLBACK_CATEGORIES).forEach(function (key) {
      var item = map[key] || FALLBACK_CATEGORIES[key];
      out.push({ key: key, label: item.label, color: item.color });
    });
    return out;
  }
  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function navURL(spot) {
    return "https://uri.amap.com/navigation?to=" + spot.lng + "," + spot.lat + "," + encodeURIComponent(spot.name) + "&mode=car&policy=1&src=qingyuan-map&coordinate=gaode&callnative=1";
  }
  function starsHTML(rating) {
    var value = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
    var out = "";
    for (var i = 0; i < 5; i++) out += '<span class="' + (i < value ? "on" : "") + '">★</span>';
    return out;
  }
  function tagsHTML(raw) {
    try {
      var list = typeof raw === "string" ? JSON.parse(raw) : (Array.isArray(raw) ? raw : []);
      return list.map(function (tag) { return '<span class="tag-chip">' + esc(tag) + "</span>"; }).join("");
    } catch (e) { return ""; }
  }
  function toast(msg) {
    try { if (typeof showToast === "function") { showToast(msg); return; } } catch (e) { }
  }
  var HOME_CAT_PLACEHOLDERS = {
    scenic: "assets/cat-scenic.jpg",
    food: "assets/cat-food.jpg",
    shopping: "assets/cat-shopping.svg",
    medical: "assets/cat-medical.svg",
    school: "assets/cat-school.svg",
    transit: "assets/cat-transit.svg"
  };
  var homeCategory = "all";
  var homeBound = false;

  function openDetail(id) {
    try {
      if (typeof state !== "undefined" && state && Array.isArray(state.mapSpots)) {
        var exists = state.mapSpots.some(function (s) { return String(s.id) === String(id); })
          || (Array.isArray(state.spots) && state.spots.some(function (s) { return String(s.id) === String(id); }));
        if (!exists) {
          var found = allSpots.find(function (s) { return String(s.id) === String(id); });
          if (found) state.mapSpots.push(found);
        }
      }
    } catch (e) { }
    try { if (typeof openSpotDetail === "function") { openSpotDetail(id); return; } } catch (e) { }
    toast("暂时无法打开该地点");
  }
  function canFallbackToDemo() {
    return Boolean(window.QYDemo) && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  }
  // 优先复用 app.js 的 apiFetch（带本地演示数据兜底），没有时退回原生 fetch
  function request(path, options) {
    if (typeof window.apiFetch === "function") return window.apiFetch(path, options || {});
    return fetch(path, options || {});
  }

  /* ---------------- 数据 ---------------- */
  function loadAll(force) {
    if (!force && allSpots.length && Date.now() - loadedAt < CACHE_TTL) return Promise.resolve(allSpots);
    if (loading) return loading;
    errorText = "";
    loading = (function () {
      var rows = [];
      function step(page) {
        if (page > 20) return Promise.resolve(rows);
        return request(API_BASE + "/spots?page=" + page + "&limit=50").then(function (response) {
          if (!response.ok) throw new Error("加载失败");
          return response.json();
        }).then(function (payload) {
          var data = Array.isArray(payload.data) ? payload.data : [];
          rows = rows.concat(data);
          if (!data.length || rows.length >= Number(payload.total || 0)) return rows;
          return step(page + 1);
        });
      }
      return step(1).then(function (result) {
        allSpots = result.map(function (spot) { return Object.assign({}, spot, { locationVerified: true }); });
        loadedAt = Date.now();
        loading = null;
        return allSpots;
      }, function (err) {
        loading = null;
        throw err;
      });
    })();
    return loading;
  }

  /* ---------------- 渲染 ---------------- */
  function spotsFor(mode) {
    if (mode === "recent") {
      // 最近加入：按收录时间倒序（同时间按 id 倒序），最新的排最前
      return allSpots.slice().sort(function (a, b) {
        var ta = String(a.created_at || ""), tb = String(b.created_at || "");
        if (ta !== tb) return tb.localeCompare(ta);
        return Number(b.id || 0) - Number(a.id || 0);
      });
    }
    return allSpots.slice();
  }

  function cardHTML(spot) {
    var item = catOf(spot.category);
    var hasImg = !!spot.image_url;
    var CAT_PLACEHOLDERS = {
      scenic: "assets/cat-scenic.jpg",
      food: "assets/cat-food.jpg",
      shopping: "assets/cat-shopping.svg",
      medical: "assets/cat-medical.svg",
      school: "assets/cat-school.svg",
      transit: "assets/cat-transit.svg"
    };
    var fallbackCover = CAT_PLACEHOLDERS[spot.category] || CAT_PLACEHOLDERS.scenic;
    var cover = hasImg
      ? '<img class="spot-cover" loading="lazy" src="' + esc(spot.image_url) + '" alt="' + esc(spot.name) + '">'
      : '<img class="spot-cover is-placeholder" loading="lazy" src="' + fallbackCover + '" alt="' + esc(item.label) + '">';
    var meta = spot.review_count
      ? '<span class="stars">' + starsHTML(spot.avg_rating) + "</span> " + Number(spot.avg_rating).toFixed(1) + "（" + spot.review_count + " 条） · " + esc(item.label)
      : '<span class="qy-browse-norating">暂无评分</span> · ' + esc(item.label);
    var tags = tagsHTML(spot.tags);
    var address = esc(spot.address || "地图上的目的地");
    var likes = spot.likes == null ? 0 : spot.likes;
    var hot = Number.isFinite(Number(spot.hot_score)) && Number(spot.hot_score) > 0
      ? '<span class="footer-stat" title="点赞 + 点评×2 + 导航×2"><iconify-icon icon="ph:fire" inline></iconify-icon> ' + spot.hot_score + "</span>"
      : "";
    var date = esc(String(spot.created_at || "").slice(0, 10));
    var desc = spot.description ? "<p>" + esc(spot.description) + "</p>" : "";
    return '<article class="spot-card" data-qy-spot-id="' + esc(spot.id) + '">'
      + cover
      + '<div class="spot-card-top"><h3>' + esc(spot.name) + '</h3><span class="category-tag" style="--chip-color:' + item.color + '">' + esc(item.label) + "</span></div>"
      + '<div class="card-meta">' + meta + "</div>"
      + (tags ? '<div class="spot-tags">' + tags + "</div>" : "")
      + '<a class="spot-address navigate-link" href="' + navURL(spot) + '" rel="noopener" data-nav-id="' + esc(spot.id) + '"><iconify-icon icon="ph:navigation-arrow" inline></iconify-icon> ' + address + " · 导航</a>"
      + desc
      + '<div class="card-footer">'
      + '<span class="footer-stat qy-like"><iconify-icon icon="ph:heart" inline></iconify-icon> ' + likes + "</span>"
      + '<span class="footer-stat"><iconify-icon icon="ph:chats" inline></iconify-icon> ' + (spot.review_count || 0) + "</span>"
      + hot
      + '<span class="qy-browse-side">'
      + (date ? '<span class="qy-browse-date">' + date + "</span>" : "")
      + '<button class="text-button qy-browse-detail" type="button" data-qy-detail="' + esc(spot.id) + '">点评 →</button>'
      + "</span>"
      + "</div></article>";
  }

  function renderFilters() {
    var holder = document.getElementById("qyBrowseFilters");
    if (!holder) return;
    holder.innerHTML = filters().map(function (item) {
      return '<button class="filter-chip' + (currentFilter === item.key ? " active" : "") + '" data-qy-filter="' + item.key + '" type="button"><span class="chip-dot" style="--chip-color:' + item.color + '"></span>' + item.label + "</button>";
    }).join("");
  }

  function renderSkeleton() {
    var list = document.getElementById("qyBrowseList");
    if (!list) return;
    var card = '<div class="skeleton-card qy-browse-skeleton"><div class="sk sk-cover"></div><div class="sk sk-line w60"></div><div class="sk sk-line w40"></div><div class="sk sk-line w80"></div></div>';
    list.innerHTML = card + card + card;
  }

  function renderList() {
    var list = document.getElementById("qyBrowseList");
    var sub = document.getElementById("qyBrowseSub");
    if (!list) return;
    var base = spotsFor(currentMode);
    var spots = currentFilter === "all" ? base : base.filter(function (spot) { return spot.category === currentFilter; });
    var filterLabel = "全部";
    filters().forEach(function (f) { if (f.key === currentFilter) filterLabel = f.label; });
    if (sub) sub.textContent = currentMode === "recent"
      ? "共 " + base.length + " 个地点 · 最新收录优先"
      : "共 " + base.length + " 个地点 · " + filterLabel + " " + spots.length + " 个 · 点卡片看评分与点评";
    if (errorText) {
      list.innerHTML = '<div class="empty-state qy-browse-empty"><p>' + esc(errorText) + '</p><button class="qy-glass-btn" id="qyBrowseRetry" type="button"><span class="qy-gb-label">重新加载</span></button></div>';
      return;
    }
    list.innerHTML = spots.length
      ? spots.map(cardHTML).join("")
      : '<div class="empty-state qy-browse-empty">这个分类下还没有地点。</div>';
  }

  function paint() {
    var title = document.getElementById("qyBrowseTitle");
    var allBtn = document.getElementById("qyBrowseAllBtn");
    if (title) title.textContent = currentMode === "recent" ? "最近加入" : "全部地点";
    if (allBtn) allBtn.hidden = currentMode !== "recent";
    renderFilters();
    if (allSpots.length) renderList();
    else if (errorText) renderList();
    else {
      renderSkeleton();
      var sub = document.getElementById("qyBrowseSub");
      if (sub) sub.textContent = "正在整理地点…";
    }
  }

  function loadAndPaint(force) {
    loadAll(force).then(function () {
      if (!allSpots.length && !errorText) errorText = "还没有收录任何地点";
      renderList();
    }, function () {
      if (!allSpots.length) {
        errorText = "加载失败，请检查网络后重试";
        renderList();
        var sub = document.getElementById("qyBrowseSub");
        if (sub) sub.textContent = "加载失败";
      }
    });
  }

  function bind() {
    if (bound) return;
    bound = true;
    var filtersEl = document.getElementById("qyBrowseFilters");
    if (filtersEl) {
      filtersEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-qy-filter]");
        if (!btn) return;
        currentFilter = btn.getAttribute("data-qy-filter") || "all";
        renderFilters();
        renderList();
      });
    }
    var listEl = document.getElementById("qyBrowseList");
    if (listEl) {
      listEl.addEventListener("click", function (e) {
        var retry = e.target.closest("#qyBrowseRetry");
        if (retry) { errorText = ""; paint(); loadAndPaint(true); return; }
        if (e.target.closest("a")) return; // 地址链接交给 app.js 的全局捕获（切实时地图并定位）
        var detailBtn = e.target.closest("[data-qy-detail]");
        if (detailBtn) { openDetail(detailBtn.getAttribute("data-qy-detail")); return; }
        if (e.target.closest("button")) return;
        var card = e.target.closest(".spot-card");
        if (card) openDetail(card.getAttribute("data-qy-spot-id"));
      });
    }
  }

  /* ---------------- 首页真实地点渲染（精选横滑 + 社区最新收录） ---------------- */
  function homeThumbOf(spot) {
    if (spot && spot.image_url) return esc(spot.image_url);
    return HOME_CAT_PLACEHOLDERS[spot && spot.category] || HOME_CAT_PLACEHOLDERS.scenic;
  }

  function homeFeaturedSpots() {
    var list = homeCategory === "all"
      ? allSpots.slice()
      : allSpots.filter(function (s) { return s.category === homeCategory; });
    list.sort(function (a, b) {
      var ha = Number(a.hot_score || 0), hb = Number(b.hot_score || 0);
      if (hb !== ha) return hb - ha;
      var ra = Number(a.avg_rating || 0), rb = Number(b.avg_rating || 0);
      if (rb !== ra) return rb - ra;
      var ca = Number(a.review_count || 0), cb = Number(b.review_count || 0);
      if (cb !== ca) return cb - ca;
      return Number(b.id || 0) - Number(a.id || 0);
    });
    return list.slice(0, 8);
  }

  function homeRecentSpots() {
    return spotsFor("recent").slice(0, 6);
  }

  function renderHomeFeatured() {
    var rail = document.getElementById("qyHomeFeaturedRail");
    var titleEl = document.getElementById("qyHomeFeaturedTitle");
    if (!rail) return;
    if (titleEl) {
      titleEl.textContent = homeCategory === "all" ? "清远精选去处" : ("清远精选 · " + catOf(homeCategory).label);
    }
    var items = homeFeaturedSpots();
    if (!items.length) {
      rail.innerHTML = '<div class="qy-home-empty">该分类下暂未收录地点，试试其他分类吧</div>';
      return;
    }
    rail.innerHTML = items.map(function (spot) {
      var cat = catOf(spot.category);
      var hasRating = Number(spot.review_count || 0) > 0 && Number(spot.avg_rating || 0) > 0;
      var badge = hasRating
        ? (Number(spot.avg_rating).toFixed(1) + " ★")
        : (Number(spot.hot_score || 0) > 0 ? ("热度 " + spot.hot_score) : "新收录");
      var addr = spot.address || spot.description || "清远社区精选点位";
      return '<button class="qy-home-card" type="button" data-home-spot-id="' + esc(spot.id) + '">'
        + '<div class="qy-home-card-media">'
        + '<img loading="lazy" src="' + homeThumbOf(spot) + '" alt="' + esc(spot.name) + '">'
        + '<span class="qy-home-card-tag">' + esc(cat.label) + "</span>"
        + '<span class="qy-home-card-score">' + esc(badge) + "</span>"
        + "</div>"
        + '<div class="qy-home-card-body">'
        + '<div class="qy-home-card-name">' + esc(spot.name) + "</div>"
        + '<div class="qy-home-card-addr">' + esc(addr) + "</div>"
        + "</div></button>";
    }).join("");
  }

  function renderHomeRecent() {
    var listEl = document.getElementById("qyHomeRecentList");
    if (!listEl) return;
    var items = homeRecentSpots();
    if (!items.length) {
      listEl.innerHTML = '<div class="qy-home-empty">暂无最新收录地点，点击上方「添加地点」来分享吧</div>';
      return;
    }
    var chev = '<svg class="qy-home-recent-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
    listEl.innerHTML = items.map(function (spot) {
      var cat = catOf(spot.category);
      var dateStr = String(spot.created_at || "").slice(5, 10);
      var metaText = esc(cat.label) + (dateStr ? (" · " + esc(dateStr)) : " · 新收录");
      var subText = spot.description || spot.address || "点击查看地点详情与社区点评";
      return '<button class="qy-home-recent-row" type="button" data-home-spot-id="' + esc(spot.id) + '">'
        + '<div class="qy-home-recent-thumb"><img loading="lazy" src="' + homeThumbOf(spot) + '" alt="' + esc(spot.name) + '"></div>'
        + '<div class="qy-home-recent-body">'
        + '<div class="qy-home-recent-top">'
        + '<span class="qy-home-recent-name">' + esc(spot.name) + "</span>"
        + '<span class="qy-home-recent-meta">' + metaText + "</span>"
        + "</div>"
        + '<div class="qy-home-recent-sub">' + esc(subText) + "</div>"
        + "</div>"
        + chev
        + "</button>";
    }).join("");
  }

  function syncHomeCatPills() {
    var catsEl = document.getElementById("qyHomeCats");
    if (!catsEl) return;
    var buttons = catsEl.querySelectorAll("[data-home-cat]");
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].getAttribute("data-home-cat") === homeCategory;
      buttons[i].classList.toggle("is-active", on);
      buttons[i].setAttribute("aria-selected", on ? "true" : "false");
    }
  }

  function bindHome() {
    if (homeBound) return;
    homeBound = true;
    var catsEl = document.getElementById("qyHomeCats");
    if (catsEl) {
      catsEl.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-home-cat]");
        if (!btn) return;
        homeCategory = btn.getAttribute("data-home-cat") || "all";
        syncHomeCatPills();
        if (allSpots.length) renderHomeFeatured();
        else renderHomeFeed(false);
      });
    }
    function onSpotClick(e) {
      var el = e.target.closest("[data-home-spot-id]");
      if (!el) return;
      openDetail(el.getAttribute("data-home-spot-id"));
    }
    var rail = document.getElementById("qyHomeFeaturedRail");
    if (rail) rail.addEventListener("click", onSpotClick);
    var recent = document.getElementById("qyHomeRecentList");
    if (recent) recent.addEventListener("click", onSpotClick);
  }

  function renderHomeFeed(force) {
    bindHome();
    syncHomeCatPills();
    if (allSpots.length && !force) {
      renderHomeFeatured();
      renderHomeRecent();
    }
    loadAll(force).then(function () {
      renderHomeFeatured();
      renderHomeRecent();
    }, function () {
      if (!allSpots.length) {
        var rail = document.getElementById("qyHomeFeaturedRail");
        var recent = document.getElementById("qyHomeRecentList");
        if (rail) rail.innerHTML = '<div class="qy-home-empty">地点加载失败，请稍后重试</div>';
        if (recent) recent.innerHTML = '<div class="qy-home-empty">暂无最新收录数据</div>';
      }
    });
  }

  function show(mode, presetFilter) {
    bind();
    mode = mode === "recent" ? "recent" : "all";
    if (typeof presetFilter === "string" && presetFilter) currentFilter = presetFilter;
    else if (mode !== currentMode) currentFilter = "all";
    currentMode = mode;
    errorText = allSpots.length ? "" : errorText;
    paint();
    loadAndPaint(false);
  }

  window.QYViews = {
    show: show,
    refresh: function () {
      if (currentMode) loadAndPaint(true);
      renderHomeFeed(true);
    },
    renderHomeFeed: renderHomeFeed,
    getHomeCategory: function () { return homeCategory; },
    current: function () { return currentMode; }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { renderHomeFeed(false); });
  } else {
    renderHomeFeed(false);
  }
})();
