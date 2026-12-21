/* =====================================================================
   QY Personal Theme —— 个性化设置（背景 / 开屏界面）
   - 背景：默认纯白；支持纯色（色号 + 深浅 + 透明度）、渐变色、上传图片做背景
   - 款式：仅保留毛玻璃 Aero（磁贴 Metro 款式已下线，始终 glass）
   - 开屏界面：默认纯白；可单独设置纯色 / 渐变色，可勾选跟随自定义背景
               （背景为图片时自动取图片主色，生成与图片相配的开屏渐变）
   持久化：localStorage（WebView 站点配置）+ 原生 SharedPreferences（启动屏 / 导航）
   ===================================================================== */
(function () {
  "use strict";

  var LS_KEY = "qy_pz_v1";
  var IMG_KEY = "qy_pz_bgimg";
  var root = document.documentElement;

  var DEFAULTS = {
    style: "glass",
    bg: { mode: "solid", color: "#ffffff", color2: "#eaf4ff", light: 0, alpha: 100, hasImage: false, auto1: "#dfe9f7", auto2: "#f7fbff" },
    tile: { mode: "solid", color: "#0078d7", color2: "#00b7c3" },
    splash: { follow: false, mode: "solid", color: "#ffffff", color2: "#dcebff" },
    text: { follow: true, color: "#122b48" }
  };
  /* 文字颜色可选色：深色系适合浅底，浅色系适合深底（也可用取色器 / 色号输入任意颜色） */
  var TEXT_COLORS = [
    { v: "#122b48", n: "墨蓝" }, { v: "#16202e", n: "墨黑" }, { v: "#1f4d3a", n: "墨绿" },
    { v: "#5a2a1f", n: "深棕" }, { v: "#4a1f3d", n: "酒红" }, { v: "#1a5aa8", n: "海蓝" },
    { v: "#ffffff", n: "纯白" }, { v: "#f3f8ff", n: "雪白" }, { v: "#f5e6c8", n: "浅金" },
    { v: "#d6e9ff", n: "冰蓝" }, { v: "#ffe08a", n: "暖黄" }, { v: "#b9f5d8", n: "薄荷" }
  ];

  var BG_SOLIDS = [
    { v: "#ffffff", n: "纯白" }, { v: "#eef6ff", n: "冰川蓝" }, { v: "#e9f7f1", n: "薄荷" },
    { v: "#fbf4e8", n: "暖沙" }, { v: "#fdeff3", n: "樱粉" }, { v: "#f1eeff", n: "薰衣草" },
    { v: "#eef1f5", n: "雾灰" }, { v: "#1f2937", n: "石墨" }
  ];
  var BG_GRADS = [
    { a: "#d9eafd", b: "#f3f9ff", n: "晴空" }, { a: "#9fd4ff", b: "#e8f5ff", n: "海盐" },
    { a: "#c7f0e4", b: "#f0fbf6", n: "青柠" }, { a: "#ffd7c4", b: "#fff0f3", n: "日落" },
    { a: "#d8ceff", b: "#f3edff", n: "紫霞" }, { a: "#16233f", b: "#3a5a8c", n: "夜幕" }
  ];
  var TILE_SOLIDS = [
    { v: "#0078d7", n: "蔚蓝" }, { v: "#00a37a", n: "湖绿" }, { v: "#e36c09", n: "琥珀" },
    { v: "#7a3fd1", n: "紫罗兰" }, { v: "#d1347a", n: "洋红" }, { v: "#00838f", n: "青碧" },
    { v: "#1b4f9c", n: "深蓝" }, { v: "#2f3542", n: "墨黑" }
  ];
  var TILE_GRADS = [
    { a: "#0078d7", b: "#00b7c3", n: "海湾" }, { a: "#e36c09", b: "#ffb400", n: "落日" },
    { a: "#7a3fd1", b: "#c04ad6", n: "电光" }, { a: "#d1347a", b: "#ff7a59", n: "晚霞" },
    { a: "#0f8f7a", b: "#00c9a7", n: "雨林" }, { a: "#1b4f9c", b: "#5b8def", n: "星河" }
  ];
  var SPLASH_SOLIDS = [
    { v: "#ffffff", n: "纯白" }, { v: "#f2f7ff", n: "初蓝" }, { v: "#e8f3ff", n: "冰蓝" },
    { v: "#e9f7f1", n: "薄荷" }, { v: "#fbf4e8", n: "暖沙" }, { v: "#f1eeff", n: "薰衣草" },
    { v: "#0f2740", n: "深海" }, { v: "#15181d", n: "墨黑" }
  ];
  var SPLASH_GRADS = [
    { a: "#ffffff", b: "#e8f3ff", n: "初白" }, { a: "#d9eafd", b: "#f4f9ff", n: "晴空" },
    { a: "#c7f0e4", b: "#f0fbf6", n: "薄荷" }, { a: "#ffd7c4", b: "#fff0f3", n: "日落" },
    { a: "#14213d", b: "#2b3a67", n: "夜色" }, { a: "#0078d7", b: "#00b7c3", n: "海湾" }
  ];

  /* ---------------- 颜色工具 ---------------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function normHex(s) {
    if (s == null) return null;
    var v = String(s).trim();
    if (!v) return null;
    if (v.charAt(0) !== "#") v = "#" + v;
    if (/^#[0-9a-fA-F]{3}$/.test(v)) {
      v = "#" + v.charAt(1) + v.charAt(1) + v.charAt(2) + v.charAt(2) + v.charAt(3) + v.charAt(3);
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(v)) return null;
    return v.toLowerCase();
  }
  function hexToRgb(hex) {
    var v = normHex(hex) || "#ffffff";
    return { r: parseInt(v.slice(1, 3), 16), g: parseInt(v.slice(3, 5), 16), b: parseInt(v.slice(5, 7), 16) };
  }
  function rgbToHex(r, g, b) {
    function h(x) { x = Math.round(clamp(x, 0, 255)); var s = x.toString(16); return s.length < 2 ? "0" + s : s; }
    return "#" + h(r) + h(g) + h(b);
  }
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, s = 0, l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s, l: l };
  }
  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    function hue(p, q, t) {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    var r, g, b;
    if (s === 0) { r = g = b = l; }
    else {
      var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      var p = 2 * l - q;
      r = hue(p, q, h + 1 / 3); g = hue(p, q, h); b = hue(p, q, h - 1 / 3);
    }
    return { r: r * 255, g: g * 255, b: b * 255 };
  }
  function hslToHex(h, s, l) { var c = hslToRgb(h, s, l); return rgbToHex(c.r, c.g, c.b); }
  function adjustLight(hex, delta) {
    if (!delta) return normHex(hex) || "#ffffff";
    var c = hexToRgb(hex), hsl = rgbToHsl(c.r, c.g, c.b);
    /* 正数 = 加深（向黑靠近），负数 = 变浅（向白靠近），范围 ±50 对应最多一半幅度 */
    if (delta > 0) hsl.l = clamp(hsl.l * (1 - delta / 100), 0, 1);
    else hsl.l = clamp(hsl.l + (1 - hsl.l) * (-delta / 100), 0, 1);
    return hslToHex(hsl.h, hsl.s, hsl.l);
  }
  /** 有效背景色：色号 + 深浅（±50）+ 透明度（0~100，向白底混合） */
  function effectiveHex(hex, light, alpha) {
    var c = hexToRgb(adjustLight(hex, Number(light) || 0));
    var a = clamp((alpha == null ? 100 : Number(alpha)) / 100, 0, 1);
    return rgbToHex(c.r * a + 255 * (1 - a), c.g * a + 255 * (1 - a), c.b * a + 255 * (1 - a));
  }
  function relLum(hex) {
    var c = hexToRgb(hex);
    function ch(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
  }
  function isDarkHex(hex) { return relLum(hex) < 0.34; }
  function inkFor(hex) { return relLum(hex) < 0.42 ? "#ffffff" : "#14181f"; }
  function mixHex(a, b, t) {
    var x = hexToRgb(a), y = hexToRgb(b);
    return rgbToHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
  }

  /* ---------------- 持久化 ---------------- */
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function loadState() {
    var s = clone(DEFAULTS);
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (raw) {
        var p = JSON.parse(raw);
        if (p && typeof p === "object") {
          /* 磁贴款式已下线：历史数据中的 style=tile 一律回落到毛玻璃 */
          s.style = "glass";
          if (p.bg && typeof p.bg === "object") {
            var bg = p.bg;
            if (bg.mode === "solid" || bg.mode === "gradient" || bg.mode === "image") s.bg.mode = bg.mode;
            s.bg.color = normHex(bg.color) || s.bg.color;
            s.bg.color2 = normHex(bg.color2) || s.bg.color2;
            s.bg.light = clamp(Number(bg.light) || 0, -50, 50);
            s.bg.alpha = clamp(bg.alpha == null ? 100 : Number(bg.alpha), 0, 100);
            s.bg.hasImage = !!bg.hasImage;
            s.bg.auto1 = normHex(bg.auto1) || s.bg.auto1;
            s.bg.auto2 = normHex(bg.auto2) || s.bg.auto2;
          }
          if (p.tile && typeof p.tile === "object") {
            if (p.tile.mode === "solid" || p.tile.mode === "gradient") s.tile.mode = p.tile.mode;
            s.tile.color = normHex(p.tile.color) || s.tile.color;
            s.tile.color2 = normHex(p.tile.color2) || s.tile.color2;
          }
          if (p.splash && typeof p.splash === "object") {
            s.splash.follow = !!p.splash.follow;
            if (p.splash.mode === "solid" || p.splash.mode === "gradient") s.splash.mode = p.splash.mode;
            s.splash.color = normHex(p.splash.color) || s.splash.color;
            s.splash.color2 = normHex(p.splash.color2) || s.splash.color2;
          }
          if (p.text && typeof p.text === "object") {
            s.text.follow = p.text.follow !== false;
            s.text.color = normHex(p.text.color) || s.text.color;
          }
        }
      }
    } catch (e) { }
    return s;
  }
  function readImg() {
    try { var v = localStorage.getItem(IMG_KEY); return v && v.indexOf("data:image") === 0 ? v : ""; } catch (e) { return ""; }
  }
  function saveState() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) { }
  }

  var state = loadState();
  var bgImage = readImg();
  if (!bgImage && state.bg.mode === "image") state.bg.mode = "solid";
  var appliedStyle = "glass"; // 仅保留毛玻璃款式

  /* ---------------- 计算当前视觉 ---------------- */
  function currentBg() {
    var bg = state.bg, c1, c2;
    if (bg.mode === "image" && bgImage) {
      c1 = normHex(bg.auto1) || "#dfe9f7"; c2 = normHex(bg.auto2) || "#f7fbff";
      return { solid: c1, layer: 'url("' + bgImage + '")', dark: false, mode: "image", c1: c1, c2: c2 };
    }
    if (bg.mode === "gradient") {
      c1 = effectiveHex(bg.color, bg.light, bg.alpha);
      c2 = effectiveHex(bg.color2, bg.light, bg.alpha);
      return { solid: c1, layer: "linear-gradient(160deg," + c1 + " 0%," + c2 + " 100%)", dark: isDarkHex(c1) && isDarkHex(c2), mode: "gradient", c1: c1, c2: c2 };
    }
    c1 = effectiveHex(bg.color, bg.light, bg.alpha);
    return { solid: c1, layer: "none", dark: isDarkHex(c1), mode: "solid", c1: c1, c2: c1 };
  }

  function resolveSplash() {
    var sp = state.splash, bg = state.bg;
    if (sp.follow) {
      if (bg.mode === "image" && bgImage) {
        var a1 = normHex(bg.auto1) || "#dfe9f7", a2 = normHex(bg.auto2) || "#f7fbff";
        return { mode: "gradient", c1: a1, c2: a2, label: "跟随背景 · 图片自适应" };
      }
      if (bg.mode === "gradient") {
        var g1 = effectiveHex(bg.color, bg.light, bg.alpha), g2 = effectiveHex(bg.color2, bg.light, bg.alpha);
        return { mode: "gradient", c1: g1, c2: g2, label: "跟随背景 · 渐变" };
      }
      var s1 = effectiveHex(bg.color, bg.light, bg.alpha);
      return { mode: "solid", c1: s1, c2: s1, label: s1 === "#ffffff" ? "跟随背景 · 纯白" : "跟随背景 · 纯色" };
    }
    if (sp.mode === "gradient") {
      var x1 = normHex(sp.color) || "#ffffff", x2 = normHex(sp.color2) || "#dcebff";
      return { mode: "gradient", c1: x1, c2: x2, label: "自定义渐变" };
    }
    var y1 = normHex(sp.color) || "#ffffff";
    return { mode: "solid", c1: y1, c2: y1, label: y1 === "#ffffff" ? "纯白" : "自定义纯色" };
  }

  function applyVisual() {
    var vis = currentBg();
    root.style.setProperty("--qy-bg-solid", vis.solid);
    root.style.setProperty("--qy-bg-layer", vis.layer);
    root.setAttribute("data-qy-dark", vis.dark ? "1" : "0");
    if (appliedStyle === "tile") root.setAttribute("data-qy-style", "tile");
    else root.setAttribute("data-qy-style", "glass");
    /* 文字颜色：默认跟随背景深浅（玻璃款式由 CSS 的 data-qy-dark 处理，磁贴款式随磁贴墨色）；
       用户在「个性化设置 → 文字颜色」里自定义后，用内联变量覆盖 --qy-ink / --qy-ink-2 / --qy-mute */
    var customText = state.text && !state.text.follow ? normHex(state.text.color) : null;
    if (customText) {
      var textBg = vis.solid || "#ffffff";
      root.style.setProperty("--qy-ink", customText);
      root.style.setProperty("--qy-ink-2", mixHex(customText, textBg, 0.24));
      root.style.setProperty("--qy-mute", mixHex(customText, textBg, 0.44));
      root.setAttribute("data-qy-text", "custom");
    } else {
      root.removeAttribute("data-qy-text");
      if (appliedStyle === "tile") {
        root.style.setProperty("--qy-ink", vis.dark ? "#f4f8ff" : "#16202e");
        root.style.setProperty("--qy-ink-2", vis.dark ? "#d7e2f2" : "#3c4c60");
        root.style.setProperty("--qy-mute", vis.dark ? "#aebfd3" : "#5f7187");
      } else {
        root.style.removeProperty("--qy-ink");
        root.style.removeProperty("--qy-ink-2");
        root.style.removeProperty("--qy-mute");
      }
    }

    var t = state.tile;
    var c1 = normHex(t.color) || "#0078d7", c2 = normHex(t.color2) || "#00b7c3";
    var tbg = t.mode === "gradient" ? "linear-gradient(135deg," + c1 + " 0%," + c2 + " 100%)" : c1;
    var alt = t.mode === "gradient" ? c2 : adjustLight(c1, -8);
    var ink = inkFor(mixHex(c1, c2, 0.5));
    var card = t.mode === "gradient"
      ? "linear-gradient(135deg," + c1 + " 0%," + c2 + " 100%)"
      : "linear-gradient(150deg," + c1 + " 0%," + alt + " 100%)";
    var pad = ink === "#ffffff" ? "rgba(255,255,255,.82)" : "rgba(20,24,31,.64)";
    root.style.setProperty("--qy-tile-1", c1);
    root.style.setProperty("--qy-tile-2", c2);
    root.style.setProperty("--qy-tile-bg", tbg);
    root.style.setProperty("--qy-tile-card", card);
    root.style.setProperty("--qy-tile-alt", alt);
    root.style.setProperty("--qy-tile-ink", ink);
    root.style.setProperty("--qy-tile-ink-soft", pad);
    /* 磁贴上的叠加色（标签 / 输入框内嵌 / 封面底色 / 描边），随磁贴墨色自动切换 */
    root.style.setProperty("--qy-tile-inset", ink === "#ffffff" ? "rgba(0,0,0,.20)" : "rgba(255,255,255,.42)");
    root.style.setProperty("--qy-tile-shade", ink === "#ffffff" ? "rgba(0,0,0,.17)" : "rgba(0,0,0,.10)");
    root.style.setProperty("--qy-tile-line", ink === "#ffffff" ? "rgba(255,255,255,.22)" : "rgba(0,0,0,.12)");

    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", vis.solid);
    } catch (e) { }
  }

  function nativePayload() {
    var vis = currentBg(), sp = resolveSplash();
    return {
      style: "glass",
      activeStyle: "glass",
      dark: vis.dark ? 1 : 0,
      bg: vis.solid,
      tile1: normHex(state.tile.color) || "#0078d7",
      tile2: normHex(state.tile.color2) || "#00b7c3",
      tileGrad: state.tile.mode === "gradient" ? 1 : 0,
      splashMode: sp.mode,
      splash1: normHex(sp.c1) || "#ffffff",
      splash2: normHex(sp.c2) || "#ffffff"
    };
  }
  var pushTimer = null;
  function pushNativeNow() {
    try {
      if (window.Android && typeof window.Android.saveTheme === "function") {
        window.Android.saveTheme(JSON.stringify(nativePayload()));
      }
    } catch (e) { }
  }
  function pushNative() {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () { pushTimer = null; pushNativeNow(); }, 80);
  }

  /* ---------------- DOM 工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function on(el, evt, fn) { if (el) el.addEventListener(evt, fn); }
  function setVal(el, val) { if (el && document.activeElement !== el) el.value = val; }
  function toast(msg) {
    try { if (typeof showToast === "function") { showToast(msg); return; } } catch (e) { }
  }
  function hasPanel() { return !!$("qyPzMask"); }

  /* ---------------- 面板打开/关闭 ---------------- */
  var panelOpen = false;
  function setChromeHidden(hidden) {
    /* 面板打开期间隐藏原生底部导航（否则会盖住面板底部「完成」按钮且拦截点击） */
    try {
      if (window.Android && typeof window.Android.setChromeHidden === "function") {
        window.Android.setChromeHidden(!!hidden);
      }
    } catch (e) { }
    try {
      if (document.body) document.body.classList.toggle("qy-pz-open", !!hidden);
    } catch (e) { }
  }
  function openPanel() {
    var mask = $("qyPzMask");
    if (!mask) return;
    mask.hidden = false;
    panelOpen = true;
    setChromeHidden(true);
    syncControls();
    try {
      var body = mask.querySelector(".qy-pz-body");
      if (body) body.scrollTop = 0;
    } catch (e) { }
  }
  function closePanel() {
    var mask = $("qyPzMask");
    if (mask) mask.hidden = true;
    if (panelOpen) setChromeHidden(false);
    panelOpen = false;
    saveState();
    pushNativeNow();
  }
  function isOpen() { return panelOpen; }

  /* ---------------- 背景预览 / 开屏预览 ---------------- */
  function updateBgPreview() {
    var el = $("qyPzBgPreview");
    if (!el) return;
    var vis = currentBg();
    el.style.background = vis.layer === "none" ? vis.solid : vis.layer;
    el.style.backgroundSize = "cover";
    el.style.backgroundPosition = "center";
    el.classList.toggle("is-dark", !!vis.dark);
    el.classList.toggle("has-img", vis.mode === "image");
  }
  function updateSplashPreview() {
    var el = $("qyPzSplashPreview");
    if (!el) return;
    var sp = resolveSplash();
    var avg = mixHex(sp.c1, sp.c2, 0.5);
    var ink = inkFor(avg);
    el.style.background = sp.mode === "gradient" ? "linear-gradient(150deg," + sp.c1 + " 0%," + sp.c2 + " 100%)" : sp.c1;
    el.style.setProperty("--sp-ink", ink);
    el.style.setProperty("--sp-sub", ink === "#ffffff" ? "rgba(255,255,255,.78)" : "rgba(20,24,31,.62)");
    el.classList.toggle("is-tile", state.style === "tile");
    el.classList.toggle("is-dark", ink === "#ffffff");
    var t = state.tile;
    el.style.setProperty("--sp-tile-1", normHex(t.color) || "#0078d7");
    el.style.setProperty("--sp-tile-2", normHex(t.color2) || "#00b7c3");
    var lab = $("qyPzSplashModeLabel");
    if (lab) lab.textContent = sp.label;
    var hint = $("qyPzSplashHint");
    if (hint) {
      var bg = state.bg;
      if (state.splash.follow && bg.mode === "image" && bgImage) {
        hint.textContent = "已勾选跟随：上传的背景图片会自动提取主色，生成与图片相配的开屏渐变；毛玻璃与磁贴款式的开屏样式不同。";
      } else if (state.splash.follow) {
        hint.textContent = "已勾选跟随：开屏颜色将使用当前自定义背景的" + (bg.mode === "gradient" ? "渐变色" : "纯色") + "；毛玻璃与磁贴款式的开屏样式不同。";
      } else {
        hint.textContent = "开屏界面初始为纯白；重新进入应用后生效。毛玻璃与磁贴款式的开屏样式不同。";
      }
    }
  }

  /* ---------------- 预设色块 ---------------- */
  function makeSwatch(bgCss, name, active, onClick) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "qy-pz-swatch" + (active ? " is-on" : "");
    b.title = name;
    b.innerHTML = '<span class="qy-pz-swatch-dot" style="background:' + bgCss + '"></span><em>' + name + "</em>";
    b.addEventListener("click", onClick);
    return b;
  }
  function fillPresets() {
    var box = $("qyPzBgSolids");
    if (box) {
      box.innerHTML = "";
      BG_SOLIDS.forEach(function (item) {
        var active = state.bg.mode === "solid" && normHex(state.bg.color) === item.v && !state.bg.light && state.bg.alpha === 100;
        box.appendChild(makeSwatch(item.v, item.n, active, function () {
          state.bg.mode = "solid"; state.bg.color = item.v; state.bg.light = 0; state.bg.alpha = 100;
          commit(); toast("背景已设为「" + item.n + "」");
        }));
      });
    }
    var gbox = $("qyPzBgGradients");
    if (gbox) {
      gbox.innerHTML = "";
      BG_GRADS.forEach(function (item) {
        var active = state.bg.mode === "gradient" && normHex(state.bg.color) === item.a && normHex(state.bg.color2) === item.b && !state.bg.light && state.bg.alpha === 100;
        gbox.appendChild(makeSwatch("linear-gradient(135deg," + item.a + "," + item.b + ")", item.n, active, function () {
          state.bg.mode = "gradient"; state.bg.color = item.a; state.bg.color2 = item.b; state.bg.light = 0; state.bg.alpha = 100;
          commit(); toast("背景已设为「" + item.n + "」渐变");
        }));
      });
    }
    var ts = $("qyPzTileSolids");
    if (ts) {
      ts.innerHTML = "";
      TILE_SOLIDS.forEach(function (item) {
        var active = state.tile.mode === "solid" && normHex(state.tile.color) === item.v;
        ts.appendChild(makeSwatch(item.v, item.n, active, function () {
          state.tile.mode = "solid"; state.tile.color = item.v; commit(); toast("磁贴颜色已设为「" + item.n + "」");
        }));
      });
    }
    var tg = $("qyPzTileGradients");
    if (tg) {
      tg.innerHTML = "";
      TILE_GRADS.forEach(function (item) {
        var active = state.tile.mode === "gradient" && normHex(state.tile.color) === item.a && normHex(state.tile.color2) === item.b;
        tg.appendChild(makeSwatch("linear-gradient(135deg," + item.a + "," + item.b + ")", item.n, active, function () {
          state.tile.mode = "gradient"; state.tile.color = item.a; state.tile.color2 = item.b; commit(); toast("磁贴已设为「" + item.n + "」渐变");
        }));
      });
    }
    var ss = $("qyPzSplashSolids");
    if (ss) {
      ss.innerHTML = "";
      SPLASH_SOLIDS.forEach(function (item) {
        var active = !state.splash.follow && state.splash.mode === "solid" && normHex(state.splash.color) === item.v;
        ss.appendChild(makeSwatch(item.v, item.n, active, function () {
          state.splash.follow = false; state.splash.mode = "solid"; state.splash.color = item.v; commit(); toast("开屏已设为「" + item.n + "」");
        }));
      });
    }
    var sg = $("qyPzSplashGradients");
    if (sg) {
      sg.innerHTML = "";
      SPLASH_GRADS.forEach(function (item) {
        var active = !state.splash.follow && state.splash.mode === "gradient" && normHex(state.splash.color) === item.a && normHex(state.splash.color2) === item.b;
        sg.appendChild(makeSwatch("linear-gradient(135deg," + item.a + "," + item.b + ")", item.n, active, function () {
          state.splash.follow = false; state.splash.mode = "gradient"; state.splash.color = item.a; state.splash.color2 = item.b; commit(); toast("开屏已设为「" + item.n + "」渐变");
        }));
      });
    }
  }

  /* ---------------- 文字颜色：预览 / 预设 / 控件同步 ---------------- */
  function updateTextPreview() {
    var el = $("qyPzTextPreview");
    if (!el) return;
    var vis = currentBg();
    var bg = (vis.mode === "image" && vis.c1) ? vis.c1 : (vis.solid || "#ffffff");
    if (vis.mode === "gradient") bg = mixHex(vis.c1, vis.c2, 0.5);
    var custom = state.text && !state.text.follow ? normHex(state.text.color) : null;
    var ink = custom || inkFor(bg);
    var sub = custom ? mixHex(custom, bg, 0.26) : (isDarkHex(bg) ? "rgba(255,255,255,.78)" : "rgba(20,24,31,.68)");
    el.style.background = vis.layer === "none" ? bg : vis.layer;
    el.style.backgroundSize = "cover";
    el.style.backgroundPosition = "center";
    el.classList.toggle("is-dark", isDarkHex(bg));
    var titleEl = $("qyPzTextPreviewTitle"), bodyEl = $("qyPzTextPreviewBody");
    if (titleEl) titleEl.style.color = ink;
    if (bodyEl) bodyEl.style.color = sub;
    var hint = $("qyPzTextHint");
    if (hint) {
      if (!custom) {
        hint.classList.remove("is-warn");
        hint.textContent = "自动跟随背景深浅：浅色背景用深色字、深色背景用浅色字；取消勾选即可自由设置任意文字颜色。";
      } else {
        var low = Math.abs(relLum(custom) - relLum(bg)) < 0.28;
        hint.classList.toggle("is-warn", low);
        hint.textContent = low
          ? "当前文字色（" + custom.toUpperCase() + "）与背景对比偏低，可能看不清，建议换一个更浅或更深的颜色。"
          : "正在使用自定义文字颜色 " + custom.toUpperCase() + "：标题、正文与辅助文字都会随之变化。";
      }
    }
  }
  function fillTextPresets() {
    var box = $("qyPzTextPresets");
    if (!box) return;
    box.innerHTML = "";
    var cur = normHex(state.text.color);
    TEXT_COLORS.forEach(function (item) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "qy-pz-swatch" + (!state.text.follow && cur === item.v ? " is-on" : "");
      b.title = item.n;
      b.setAttribute("data-color", item.v);
      b.innerHTML = '<span class="qy-pz-swatch-dot" style="background:' + item.v + '"></span><em>' + item.n + "</em>";
      b.addEventListener("click", function () {
        state.text.follow = false;
        state.text.color = item.v;
        commit();
        toast("文字颜色已设为「" + item.n + "」");
      });
      box.appendChild(b);
    });
  }
  function syncTextControls() {
    if (!hasPanel()) return;
    var t = state.text || DEFAULTS.text;
    var follow = $("qyPzTextFollow");
    if (follow) follow.checked = !!t.follow;
    var box = $("qyPzTextCustom");
    if (box) {
      box.classList.toggle("is-disabled", !!t.follow);
      var fields = box.querySelectorAll("input, button");
      for (var i = 0; i < fields.length; i++) fields[i].disabled = !!t.follow;
    }
    var lab = $("qyPzTextModeLabel");
    if (lab) lab.textContent = t.follow ? "跟随背景" : "自定义";
    var col = normHex(t.color) || "#122b48";
    setVal($("qyPzTextColor"), col);
    setVal($("qyPzTextHex"), col.toUpperCase());
    var sws = document.querySelectorAll("#qyPzTextPresets .qy-pz-swatch");
    for (var j = 0; j < sws.length; j++) {
      sws[j].classList.toggle("is-on", !t.follow && sws[j].getAttribute("data-color") === col);
    }
    updateTextPreview();
  }

  /* ---------------- 控件同步 ---------------- */
  function updateSliderLabels() {
    var lv = $("qyPzBgLightVal");
    if (lv) lv.textContent = !state.bg.light ? "标准" : (state.bg.light < 0 ? "浅 " + (-state.bg.light) : "深 " + state.bg.light);
    var av = $("qyPzBgAlphaVal");
    if (av) av.textContent = Math.round(state.bg.alpha) + "%";
  }
  function syncControls() {
    if (!hasPanel()) return;
    var bg = state.bg, tile = state.tile, sp = state.splash;

    /* 背景 */
    var bgSeg = document.querySelectorAll("[data-bg-mode]");
    for (var i = 0; i < bgSeg.length; i++) bgSeg[i].classList.toggle("is-on", bgSeg[i].getAttribute("data-bg-mode") === bg.mode);
    var wrap = $("qyPzBgColorWrap");
    if (wrap) wrap.hidden = bg.mode === "image";
    var c2w = $("qyPzBgColor2Wrap"), h2 = $("qyPzBgHex2");
    if (c2w) c2w.hidden = bg.mode !== "gradient";
    if (h2) h2.hidden = bg.mode !== "gradient";
    setVal($("qyPzBgColor"), bg.color);
    setVal($("qyPzBgHex"), bg.color.toUpperCase());
    setVal($("qyPzBgColor2"), bg.color2);
    setVal($("qyPzBgHex2"), bg.color2.toUpperCase());
    setVal($("qyPzBgLight"), bg.light);
    setVal($("qyPzBgAlpha"), bg.alpha);
    updateSliderLabels();
    var bml = $("qyPzBgModeLabel");
    if (bml) bml.textContent = bg.mode === "image" ? "图片" : (bg.mode === "gradient" ? "渐变色" : "纯色");
    var clr = $("qyPzBgClear");
    if (clr) clr.hidden = !(bg.mode === "image" && bgImage);
    var hint = $("qyPzImgHint");
    if (hint) {
      hint.textContent = bg.mode === "image" && bgImage
        ? "正在使用自定义图片作背景（自动提取主色 " + (bg.auto1 || "").toUpperCase() + " 作为开屏自适应色）。"
        : "支持纯色、渐变或你自己的照片；背景会实时透到毛玻璃按钮里。";
    }

    /* 款式 */
    var cards = document.querySelectorAll(".qy-pz-style");
    for (var j = 0; j < cards.length; j++) cards[j].classList.toggle("is-on", cards[j].getAttribute("data-style") === state.style);
    var pend = $("qyPzPending");
    if (pend) pend.hidden = state.style === appliedStyle;
    var gl = $("qyPzStyleGlass"), tl = $("qyPzStyleTile");
    if (gl) gl.classList.toggle("is-applied", appliedStyle === "glass");
    if (tl) tl.classList.toggle("is-applied", appliedStyle === "tile");

    /* 磁贴颜色 */
    var tsec = $("qyPzTileSec");
    if (tsec) tsec.hidden = state.style !== "tile";
    var tSeg = document.querySelectorAll("[data-tile-mode]");
    for (var k = 0; k < tSeg.length; k++) tSeg[k].classList.toggle("is-on", tSeg[k].getAttribute("data-tile-mode") === tile.mode);
    var tc2w = $("qyPzTileColor2Wrap"), th2 = $("qyPzTileHex2");
    if (tc2w) tc2w.hidden = tile.mode !== "gradient";
    if (th2) th2.hidden = tile.mode !== "gradient";
    setVal($("qyPzTileColor"), tile.color);
    setVal($("qyPzTileHex"), tile.color.toUpperCase());
    setVal($("qyPzTileColor2"), tile.color2);
    setVal($("qyPzTileHex2"), tile.color2.toUpperCase());

    /* 开屏界面 */
    var follow = $("qyPzSplashFollow");
    if (follow) follow.checked = !!sp.follow;
    var custom = $("qyPzSplashCustom");
    if (custom) {
      custom.classList.toggle("is-disabled", !!sp.follow);
      var inputs = custom.querySelectorAll("input, button");
      for (var m = 0; m < inputs.length; m++) inputs[m].disabled = !!sp.follow;
    }
    var sSeg = document.querySelectorAll("[data-splash-mode]");
    for (var n = 0; n < sSeg.length; n++) sSeg[n].classList.toggle("is-on", sSeg[n].getAttribute("data-splash-mode") === sp.mode);
    var sc2w = $("qyPzSplashColor2Wrap"), sh2 = $("qyPzSplashHex2");
    if (sc2w) sc2w.hidden = sp.mode !== "gradient";
    if (sh2) sh2.hidden = sp.mode !== "gradient";
    setVal($("qyPzSplashColor"), sp.color);
    setVal($("qyPzSplashHex"), sp.color.toUpperCase());
    setVal($("qyPzSplashColor2"), sp.color2);
    setVal($("qyPzSplashHex2"), sp.color2.toUpperCase());

    fillPresets();
    fillTextPresets();
    updateBgPreview();
    updateSplashPreview();
    syncTextControls();
  }

  /* ---------------- 变更提交 ---------------- */
  function commit(light) {
    saveState();
    applyVisual();
    if (light !== true) syncControls();
    else { updateSliderLabels(); fillPresets(); updateBgPreview(); updateSplashPreview(); syncTextControls(); }
    pushNative();
  }

  /* ---------------- 背景图片 ---------------- */
  function handleImageFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type || "")) { toast("请选择图片文件"); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        try {
          var maxW = 1280, sc = Math.min(1, maxW / Math.max(1, img.width));
          if (sc < 0.2) sc = 0.2;
          var w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc));
          var c = document.createElement("canvas"); c.width = w; c.height = h;
          var ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0, w, h);
          var out = c.toDataURL("image/jpeg", 0.82);
          if (out.length > 2200000) {
            var sc2 = Math.min(1, 900 / Math.max(1, Math.max(img.width, img.height)));
            c.width = Math.max(1, Math.round(img.width * sc2));
            c.height = Math.max(1, Math.round(img.height * sc2));
            ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0, c.width, c.height);
            out = c.toDataURL("image/jpeg", 0.7);
          }
          if (out.length > 2600000) { toast("图片过大，请更换一张较小的图片"); return; }
          try { localStorage.setItem(IMG_KEY, out); } catch (e) { toast("图片过大，存储空间不足，请更换较小的图片"); return; }
          bgImage = out;
          /* 自动提取图片主色：低分辨率取样取平均，再转成一对协调的渐变色 */
          var ac = document.createElement("canvas"); ac.width = 28; ac.height = 28;
          var ax = ac.getContext("2d"); ax.drawImage(img, 0, 0, 28, 28);
          var data = ax.getImageData(0, 0, 28, 28).data, r = 0, g = 0, b = 0, cnt = 0;
          for (var i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; cnt++;
          }
          if (cnt) { r /= cnt; g /= cnt; b /= cnt; } else { r = 220; g = 232; b = 246; }
          var hsl = rgbToHsl(r, g, b);
          state.bg.auto1 = hslToHex(hsl.h, clamp(hsl.s * 1.15 + 0.06, 0, 0.72), clamp(hsl.l, 0.34, 0.62));
          state.bg.auto2 = hslToHex((hsl.h + 38) % 360, clamp(hsl.s + 0.05, 0, 0.6), clamp(hsl.l + 0.18, 0.52, 0.86));
          state.bg.mode = "image";
          state.bg.hasImage = true;
          /* 上传图片作为背景：开屏界面自动改为跟随背景（按图片主色自适应） */
          state.splash.follow = true;
          commit();
          toast("背景图片已应用，开屏界面已按图片主色自适应");
        } catch (err) {
          toast("图片处理失败，请换一张图片");
        }
      };
      img.onerror = function () { toast("图片读取失败，请换一张图片"); };
      img.src = String(reader.result);
    };
    reader.onerror = function () { toast("图片读取失败"); };
    reader.readAsDataURL(file);
  }

  function bindHex(input, applyFn) {
    if (!input) return;
    input.addEventListener("change", function () {
      var v = normHex(input.value);
      if (!v) { syncControls(); toast("色号格式应为 #RRGGBB"); return; }
      input.value = v.toUpperCase();
      applyFn(v);
    });
  }

  /* ---------------- 事件绑定 ---------------- */
  function bind() {
    var mask = $("qyPzMask");
    if (!mask) return;
    on(mask, "click", function (e) { if (e.target === mask) closePanel(); });
    on($("qyPzClose"), "click", closePanel);
    on($("qyPzDone"), "click", closePanel);
    on($("qyPzReset"), "click", function () {
      state = clone(DEFAULTS);
      bgImage = "";
      try { localStorage.removeItem(IMG_KEY); } catch (e) { }
      saveState();
      applyVisual();
      syncControls();
      pushNativeNow();
      toast("已恢复默认设置");
    });

    /* 背景 */
    var bgSeg = document.querySelectorAll("[data-bg-mode]");
    for (var i = 0; i < bgSeg.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var m = btn.getAttribute("data-bg-mode");
          if (m === "image") {
            if (bgImage) { state.bg.mode = "image"; commit(); }
            else { var f = $("qyPzBgFile"); if (f) f.click(); }
            return;
          }
          state.bg.mode = m; commit();
        });
      })(bgSeg[i]);
    }
    on($("qyPzBgColor"), "input", function () { state.bg.color = normHex(this.value) || state.bg.color; if (state.bg.mode === "image") state.bg.mode = "solid"; commit(true); });
    on($("qyPzBgColor2"), "input", function () { state.bg.color2 = normHex(this.value) || state.bg.color2; commit(true); });
    bindHex($("qyPzBgHex"), function (v) { state.bg.color = v; if (state.bg.mode === "image") state.bg.mode = "solid"; commit(); });
    bindHex($("qyPzBgHex2"), function (v) { state.bg.color2 = v; commit(); });
    on($("qyPzBgLight"), "input", function () { state.bg.light = clamp(Number(this.value) || 0, -50, 50); commit(true); });
    on($("qyPzBgAlpha"), "input", function () { state.bg.alpha = clamp(Number(this.value), 0, 100); commit(true); });
    on($("qyPzBgUpload"), "click", function () { var f = $("qyPzBgFile"); if (f) { f.value = ""; f.click(); } });
    on($("qyPzBgFile"), "change", function () { var f = this.files && this.files[0]; handleImageFile(f); });
    on($("qyPzBgClear"), "click", function () {
      bgImage = "";
      try { localStorage.removeItem(IMG_KEY); } catch (e) { }
      state.bg.hasImage = false; state.bg.mode = "solid";
      commit(); toast("已移除背景图片");
    });

    /* 款式 */
    var cards = document.querySelectorAll(".qy-pz-style");
    for (var j = 0; j < cards.length; j++) {
      (function (card) {
        card.addEventListener("click", function () {
          var s = card.getAttribute("data-style");
          if (state.style === s) return;
          state.style = s;
          saveState();
          syncControls();
          pushNativeNow();
          toast(s === "tile" ? "已选择磁贴款式，重新进入应用后生效" : "已选择毛玻璃款式，重新进入应用后生效");
        });
      })(cards[j]);
    }
    on($("qyPzReloadBtn"), "click", function () {
      saveState();
      var payload = JSON.stringify(nativePayload());
      try {
        if (window.Android && typeof window.Android.applyAndReload === "function") {
          setChromeHidden(false);
          window.Android.applyAndReload(payload);
          return;
        }
      } catch (e) { }
      try { location.reload(); } catch (e) { }
    });

    /* 磁贴颜色 */
    var tSeg = document.querySelectorAll("[data-tile-mode]");
    for (var k = 0; k < tSeg.length; k++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          state.tile.mode = btn.getAttribute("data-tile-mode");
          commit();
        });
      })(tSeg[k]);
    }
    on($("qyPzTileColor"), "input", function () { state.tile.color = normHex(this.value) || state.tile.color; commit(true); });
    on($("qyPzTileColor2"), "input", function () { state.tile.color2 = normHex(this.value) || state.tile.color2; commit(true); });
    bindHex($("qyPzTileHex"), function (v) { state.tile.color = v; commit(); });
    bindHex($("qyPzTileHex2"), function (v) { state.tile.color2 = v; commit(); });

    /* 文字颜色 */
    on($("qyPzTextFollow"), "change", function () {
      state.text.follow = !!this.checked;
      commit();
      toast(state.text.follow ? "文字颜色已设为跟随背景深浅" : "已切换为自定义文字颜色，可在下方选色");
    });
    on($("qyPzTextColor"), "input", function () {
      var v = normHex(this.value);
      if (!v) return;
      state.text.follow = false;
      state.text.color = v;
      commit(true);
    });
    on($("qyPzTextColor"), "change", function () { state.text.follow = false; commit(); });
    bindHex($("qyPzTextHex"), function (v) { state.text.follow = false; state.text.color = v; commit(); });

    /* 开屏界面 */
    on($("qyPzSplashFollow"), "change", function () {
      state.splash.follow = !!this.checked;
      commit();
      toast(state.splash.follow ? "开屏界面已设为跟随自定义背景" : "开屏界面已恢复独立设置");
    });
    var sSeg = document.querySelectorAll("[data-splash-mode]");
    for (var m = 0; m < sSeg.length; m++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          state.splash.mode = btn.getAttribute("data-splash-mode");
          commit();
        });
      })(sSeg[m]);
    }
    on($("qyPzSplashColor"), "input", function () { state.splash.color = normHex(this.value) || state.splash.color; state.splash.follow = false; commit(true); });
    on($("qyPzSplashColor2"), "input", function () { state.splash.color2 = normHex(this.value) || state.splash.color2; state.splash.follow = false; commit(true); });
    bindHex($("qyPzSplashHex"), function (v) { state.splash.color = v; state.splash.follow = false; commit(); });
    bindHex($("qyPzSplashHex2"), function (v) { state.splash.color2 = v; state.splash.follow = false; commit(); });
  }

  /* ---------------- 启动 ---------------- */
  applyVisual();
  pushNative(); // 启动时把当前配置同步给原生（启动屏 / 导航 / 根背景）
  function init() {
    if (!hasPanel()) return;
    bind();
    /* 首次启动或重复进入时，保证原生配置与 WebView 侧一致 */
    pushNativeNow();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.QYTheme = {
    open: openPanel,
    close: closePanel,
    isOpen: isOpen,
    appliedStyle: function () { return appliedStyle; },
    refresh: applyVisual,
    _util: {
      normHex: normHex, hexToRgb: hexToRgb, rgbToHsl: rgbToHsl, hslToHex: hslToHex,
      adjustLight: adjustLight, effectiveHex: effectiveHex, relLum: relLum, inkFor: inkFor,
      mixHex: mixHex, resolveSplash: resolveSplash, currentBg: currentBg, nativePayload: nativePayload
    }
  };
})();
