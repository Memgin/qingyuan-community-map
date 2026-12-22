/* =====================================================================
   QYShareSheet —— 统一编辑感分享面板 + 高清 Canvas 卡片渲染 + 离线可扫二维码
   - 覆盖四大场景：地图卡片（map）/ 私人清单（private）/ 地点明信片（spot）/ 行程复盘（recap）
   - 支持三套卡片风格：北江青岚 / 松墨夜 / 暖纸版
   - 优先调用原生受控桥 shareImage / saveImage（FileProvider + MediaStore），
     浏览器环境自动降级为 PNG 下载 / Web Share / 剪贴板复制
   ===================================================================== */
(function () {
  "use strict";

  var SITE_ORIGIN = "https://qymap.pages.dev";
  var CAT_LABEL = {
    scenic: "景点", food: "美食", shopping: "商圈",
    medical: "医疗", school: "学校", transit: "车站"
  };
  var CAT_ART = {
    scenic: "assets/cat-scenic.jpg",
    food: "assets/cat-food.jpg",
    shopping: "assets/cat-shopping.svg",
    medical: "assets/cat-medical.svg",
    school: "assets/cat-school.svg",
    transit: "assets/cat-transit.svg"
  };

  /* ------------------------------------------------------------------ */
  /* 1. 轻量离线 QR Code 编码器（ISO/IEC 18004 Byte Mode, ECC-L, V1~V8） */
  /* ------------------------------------------------------------------ */
  var QR = (function () {
    // [version] => { total, ecPerBlock, blocks: [count, dataCw], align: [] }
    // ECC Level L (versions 1..8, max capacity 192 UTF-8 bytes)
    var SPEC = [
      null,
      { cw: 26, ec: 7, b1: [1, 19], b2: [0, 0], align: [] },
      { cw: 44, ec: 10, b1: [1, 34], b2: [0, 0], align: [6, 18] },
      { cw: 70, ec: 15, b1: [1, 55], b2: [0, 0], align: [6, 22] },
      { cw: 100, ec: 20, b1: [1, 80], b2: [0, 0], align: [6, 26] },
      { cw: 134, ec: 26, b1: [1, 108], b2: [0, 0], align: [6, 30] },
      { cw: 172, ec: 18, b1: [2, 68], b2: [0, 0], align: [6, 34] },
      { cw: 196, ec: 20, b1: [2, 78], b2: [0, 0], align: [6, 22, 38] },
      { cw: 242, ec: 24, b1: [2, 97], b2: [0, 0], align: [6, 24, 42] }
    ];
    // Version info bits for V7 & V8
    var VER_BITS = { 7: 0x07c94, 8: 0x085bc };
    // Format info bits for ECC-L (01) with mask 0..7
    var FMT_BITS = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

    var EXP = new Uint8Array(512);
    var LOG = new Uint8Array(256);
    (function initGF() {
      var x = 1;
      for (var i = 0; i < 255; i++) {
        EXP[i] = x;
        LOG[x] = i;
        x <<= 1;
        if (x & 0x100) x ^= 0x11d;
      }
      for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
    })();

    function gfMul(a, b) {
      if (a === 0 || b === 0) return 0;
      return EXP[LOG[a] + LOG[b]];
    }
    function rsGen(deg) {
      var poly = [1];
      for (var i = 0; i < deg; i++) {
        var next = new Array(poly.length + 1).fill(0);
        var factor = EXP[i];
        for (var j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], factor);
        }
        poly = next;
      }
      return poly;
    }
    function rsCompute(data, ecLen) {
      var gen = rsGen(ecLen);
      var rem = new Uint8Array(ecLen);
      for (var i = 0; i < data.length; i++) {
        var factor = data[i] ^ rem[0];
        for (var j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1];
        rem[ecLen - 1] = 0;
        if (factor !== 0) {
          for (var k = 0; k < ecLen; k++) rem[k] ^= gfMul(gen[k + 1], factor);
        }
      }
      return rem;
    }
    function utf8Bytes(str) {
      var out = [];
      for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        else if (c < 0xd800 || c >= 0xe000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        else {
          i++;
          c = 0x10000 + (((c & 0x3ff) << 10) | (str.charCodeAt(i) & 0x3ff));
          out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
      }
      return out;
    }

    function encode(text) {
      var bytes = utf8Bytes(String(text || SITE_ORIGIN));
      var ver = 1;
      for (; ver <= 8; ver++) {
        var cap = SPEC[ver].b1[0] * SPEC[ver].b1[1] - 2; // 4-bit mode + 8-bit len + 4-bit term
        if (bytes.length <= cap) break;
      }
      if (ver > 8) {
        ver = 8;
        bytes = bytes.slice(0, SPEC[8].b1[0] * SPEC[8].b1[1] - 2);
      }
      var sp = SPEC[ver];
      var totalData = sp.b1[0] * sp.b1[1];
      var bits = [];
      function pushBits(val, len) {
        for (var i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
      }
      pushBits(4, 4); // Byte mode
      pushBits(bytes.length, 8);
      for (var bi = 0; bi < bytes.length; bi++) pushBits(bytes[bi], 8);
      var maxBits = totalData * 8;
      for (var t = 0; t < 4 && bits.length < maxBits; t++) bits.push(0);
      while (bits.length % 8 !== 0) bits.push(0);
      var dataCw = [];
      for (var p = 0; p < bits.length; p += 8) {
        var b = 0;
        for (var k = 0; k < 8; k++) b = (b << 1) | bits[p + k];
        dataCw.push(b);
      }
      var pad = [0xec, 0x11];
      var pi = 0;
      while (dataCw.length < totalData) dataCw.push(pad[(pi++) & 1]);

      // Split into blocks & interleave
      var blocks = [];
      var ecs = [];
      var offset = 0;
      for (var bn = 0; bn < sp.b1[0]; bn++) {
        var blk = dataCw.slice(offset, offset + sp.b1[1]);
        offset += sp.b1[1];
        blocks.push(blk);
        ecs.push(rsCompute(blk, sp.ec));
      }
      var finalCw = [];
      for (var di = 0; di < sp.b1[1]; di++) {
        for (var bIdx = 0; bIdx < blocks.length; bIdx++) finalCw.push(blocks[bIdx][di]);
      }
      for (var ei = 0; ei < sp.ec; ei++) {
        for (var eIdx = 0; eIdx < ecs.length; eIdx++) finalCw.push(ecs[eIdx][ei]);
      }

      var size = ver * 4 + 17;
      var mat = [];
      var func = [];
      for (var r = 0; r < size; r++) {
        mat.push(new Uint8Array(size));
        func.push(new Uint8Array(size));
      }
      function setMod(r, c, v) {
        if (r < 0 || c < 0 || r >= size || c >= size) return;
        mat[r][c] = v ? 1 : 0;
        func[r][c] = 1;
      }
      function finder(r0, c0) {
        for (var dr = -1; dr <= 7; dr++) {
          for (var dc = -1; dc <= 7; dc++) {
            var r = r0 + dr, c = c0 + dc;
            if (r < 0 || c < 0 || r >= size || c >= size) continue;
            var inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            var dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
            setMod(r, c, dark ? 1 : 0);
          }
        }
      }
      finder(0, 0);
      finder(0, size - 7);
      finder(size - 7, 0);
      // Alignment patterns
      var al = sp.align;
      for (var ai = 0; ai < al.length; ai++) {
        for (var aj = 0; aj < al.length; aj++) {
          var ar = al[ai], ac = al[aj];
          if (func[ar][ac]) continue;
          for (var dr = -2; dr <= 2; dr++) {
            for (var dc = -2; dc <= 2; dc++) {
              setMod(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1 ? 1 : 0);
            }
          }
        }
      }
      // Timing patterns
      for (var ti = 8; ti < size - 8; ti++) {
        if (!func[6][ti]) setMod(6, ti, (ti & 1) === 0 ? 1 : 0);
        if (!func[ti][6]) setMod(ti, 6, (ti & 1) === 0 ? 1 : 0);
      }
      // Dark module + reserve format info
      setMod(size - 8, 8, 1);
      for (var fi = 0; fi < 9; fi++) {
        if (!func[8][fi]) setMod(8, fi, 0);
        if (!func[fi][8]) setMod(fi, 8, 0);
      }
      for (var fj = 0; fj < 8; fj++) {
        if (!func[8][size - 1 - fj]) setMod(8, size - 1 - fj, 0);
        if (!func[size - 1 - fj][8]) setMod(size - 1 - fj, 8, 0);
      }
      // Reserve & write version info for V7+
      if (VER_BITS[ver]) {
        var vb = VER_BITS[ver];
        for (var vi = 0; vi < 18; vi++) {
          var bit = (vb >> vi) & 1;
          var vr = Math.floor(vi / 3);
          var vc = size - 11 + (vi % 3);
          setMod(vr, vc, bit);
          setMod(vc, vr, bit);
        }
      }
      // Place data bits (zigzag) + mask 0 ((r + c) % 2 === 0)
      var bitIdx = 0;
      var totalBits = finalCw.length * 8;
      var upward = true;
      for (var col = size - 1; col >= 1; col -= 2) {
        if (col === 6) col = 5;
        for (var step = 0; step < size; step++) {
          var row = upward ? (size - 1 - step) : step;
          for (var dx = 0; dx < 2; dx++) {
            var cc = col - dx;
            if (func[row][cc]) continue;
            var v = 0;
            if (bitIdx < totalBits) {
              v = (finalCw[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            if (((row + cc) & 1) === 0) v ^= 1; // Mask 0
            mat[row][cc] = v;
          }
        }
        upward = !upward;
      }
      // Write format info for mask 0 (ECC-L)
      var fb = FMT_BITS[0];
      for (var m = 0; m < 15; m++) {
        var fbit = (fb >> m) & 1;
        if (m < 6) mat[m][8] = fbit;
        else if (m < 8) mat[m + 1][8] = fbit;
        else mat[size - 15 + m][8] = fbit;
        if (m < 8) mat[8][size - 1 - m] = fbit;
        else if (m < 9) mat[8][15 - m] = fbit;
        else mat[8][14 - m] = fbit;
      }
      return { size: size, modules: mat };
    }

    function drawToCanvas(ctx, text, x, y, boxSize, fg, bg) {
      var qr = encode(text);
      var quiet = 2;
      var total = qr.size + quiet * 2;
      var cell = boxSize / total;
      ctx.save();
      ctx.fillStyle = bg || "#FFFFFF";
      roundRect(ctx, x, y, boxSize, boxSize, 12);
      ctx.fill();
      ctx.fillStyle = fg || "#18201E";
      for (var r = 0; r < qr.size; r++) {
        for (var c = 0; c < qr.size; c++) {
          if (qr.modules[r][c]) {
            ctx.fillRect(
              Math.floor(x + (c + quiet) * cell),
              Math.floor(y + (r + quiet) * cell),
              Math.ceil(cell),
              Math.ceil(cell)
            );
          }
        }
      }
      ctx.restore();
    }

    return { encode: encode, drawToCanvas: drawToCanvas };
  })();

  /* ------------------------------------------------------------------ */
  /* 2. Canvas 绘图辅助函数                                              */
  /* ------------------------------------------------------------------ */
  function roundRect(ctx, x, y, w, h, r) {
    var rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function trimText(ctx, text, maxW) {
    var s = String(text || "").trim();
    if (!s) return "";
    if (ctx.measureText(s).width <= maxW) return s;
    var lo = 0, hi = s.length;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(s.slice(0, mid) + "…").width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, Math.max(1, lo)) + "…";
  }

  function wrapLines(ctx, text, maxW, maxLines) {
    var s = String(text || "").trim();
    if (!s) return [];
    var lines = [];
    var cur = "";
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === "\n") {
        lines.push(cur);
        cur = "";
        if (lines.length >= maxLines) break;
        continue;
      }
      var next = cur + ch;
      if (ctx.measureText(next).width > maxW && cur) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) break;
      } else {
        cur = next;
      }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    if (lines.length === maxLines) {
      var consumed = lines.join("").length;
      if (consumed < s.replace(/\n/g, "").length) {
        lines[maxLines - 1] = trimText(ctx, lines[maxLines - 1], maxW - 8) + (lines[maxLines - 1].endsWith("…") ? "" : "…");
      }
    }
    return lines;
  }

  function loadImg(src, fallbackSrc) {
    return new Promise(function (resolve) {
      function tryOne(url, isLast) {
        if (!url) { resolve(null); return; }
        var img = new Image();
        // 仅同源/相对资源直接绘制，避免跨域图污染 Canvas 导致 toDataURL 失败
        if (/^https?:\/\//i.test(url)) img.crossOrigin = "anonymous";
        var timer = setTimeout(function () {
          img.onload = img.onerror = null;
          if (!isLast && fallbackSrc) tryOne(fallbackSrc, true);
          else resolve(null);
        }, 2500);
        img.onload = function () {
          clearTimeout(timer);
          resolve(img);
        };
        img.onerror = function () {
          clearTimeout(timer);
          if (!isLast && fallbackSrc) tryOne(fallbackSrc, true);
          else resolve(null);
        };
        img.src = url;
      }
      tryOne(src, !fallbackSrc || src === fallbackSrc);
    });
  }

  function drawCoverImg(ctx, img, x, y, w, h, radius) {
    ctx.save();
    roundRect(ctx, x, y, w, h, radius);
    ctx.clip();
    if (img && (img.naturalWidth > 0 || /\.svg(\?|$)/i.test(img.src || ""))) {
      var isSvg = /\.svg(\?|$)/i.test(img.src || "");
      try {
        if (isSvg) {
          // SVG 自身携带 viewBox + preserveAspectRatio="xMidYMid slice"，5 参绘制可避免 Chromium 9 参源裁切偏移
          ctx.drawImage(img, x, y, w, h);
        } else {
          var ir = img.naturalWidth / img.naturalHeight;
          var tr = w / h;
          var sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
          if (ir > tr) {
            sw = img.naturalHeight * tr;
            sx = (img.naturalWidth - sw) / 2;
          } else {
            sh = img.naturalWidth / tr;
            sy = (img.naturalHeight - sh) / 2;
          }
          ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
        }
      } catch (e) {
        ctx.fillStyle = "#DCE5DF";
        ctx.fillRect(x, y, w, h);
      }
    } else {
      ctx.fillStyle = "#DCE5DF";
      ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
  }

  function safeToDataUrl(canvas) {
    try {
      return canvas.toDataURL("image/png");
    } catch (e) {
      return "";
    }
  }

  /* ------------------------------------------------------------------ */
  /* 3. 读取真实业务数据（首页精选 / 私人清单 / Lumina 复盘）             */
  /* ------------------------------------------------------------------ */
  function getRealSpots() {
    try {
      if (typeof state !== "undefined" && state) {
        if (Array.isArray(state.mapSpots) && state.mapSpots.length) return state.mapSpots;
        if (Array.isArray(state.spots) && state.spots.length) return state.spots;
      }
    } catch (e) { }
    try {
      if (window.Android && typeof window.Android.getHomeSpots === "function") {
        var arr = JSON.parse(window.Android.getHomeSpots() || "[]");
        if (Array.isArray(arr) && arr.length) return arr;
      }
    } catch (e) { }
    return [];
  }

  function getTotalSpotCount() {
    var el = document.getElementById("spotCount");
    var txt = el ? String(el.textContent || "").trim() : "";
    var n = parseInt(txt, 10);
    if (Number.isFinite(n) && n > 0) return n;
    return getRealSpots().length;
  }

  function readLatestLuminaRecap() {
    // 1. 尝试从 Lumina v3 状态或本地口袋读取最近真实保存的行程
    var keys = ["lumina_v3_state_v1", "qy_pocket_v1", "lumina_state"];
    for (var ki = 0; ki < keys.length; ki++) {
      var raw = "";
      try {
        if (window.Android && typeof window.Android.storeGet === "function" && keys[ki] === "qy_pocket_v1") {
          raw = window.Android.storeGet("qy_pocket_v1");
        }
        if (!raw) raw = localStorage.getItem(keys[ki]) || "";
        if (!raw) continue;
        var parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") continue;

        // qy_pocket_v1.plans
        if (Array.isArray(parsed.plans) && parsed.plans.length) {
          var pl = parsed.plans[0];
          var stops = Array.isArray(pl.stations) ? pl.stations : (Array.isArray(pl.stops) ? pl.stops : []);
          if (stops.length) {
            return {
              title: pl.name || pl.title || "清远同行出行记录",
              date: pl.date || new Date().toISOString().slice(0, 10),
              partySize: Number(pl.partySize || pl.membersCount || 0),
              stopCount: stops.length,
              perPersonYuan: Number.isFinite(Number(pl.perPersonYuan)) ? Math.round(Number(pl.perPersonYuan)) : null,
              returnTime: pl.returnTime || pl.endTime || "按时返程",
              stops: stops.slice(0, 5).map(function (st, idx) {
                return {
                  index: idx + 1,
                  name: st.name || st.title || ("第 " + (idx + 1) + " 站"),
                  meta: st.time || st.costText || (CAT_LABEL[st.category] || "已打卡")
                };
              }),
              hasRealTrip: true
            };
          }
        }
      } catch (e) { }
    }
    return null;
  }

  function getFirstPrivateMapSummary() {
    try {
      var list = (typeof state !== "undefined" && state)
        ? (Array.isArray(state.myMaps) ? state.myMaps : (Array.isArray(state.maps) ? state.maps : []))
        : [];
      if (list.length) {
        var m = list.find(function (x) { return String(x.id) === String(state.openMapId); }) || list[0];
        if (m) {
          return {
            id: m.id,
            name: m.name || "我的私人地图",
            description: m.description || "",
            shared: Boolean(m.shared),
            share_token: m.share_token || "",
            spot_count: Number(m.spot_count || (Array.isArray(m.spot_ids) ? m.spot_ids.length : 0))
          };
        }
      }
    } catch (e) { }
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 4. 卡片配色主题（北江青岚 / 松墨夜 / 暖纸版）                        */
  /* ------------------------------------------------------------------ */
  var CARD_THEMES = {
    pine: {
      id: "pine",
      label: "北江青岚",
      dot: "#1B5E55",
      cardBg: "#FFFFFF",
      headerA: "#1E665C",
      headerB: "#144740",
      headerInk: "#FAF9F5",
      headerSub: "rgba(250, 249, 245, 0.78)",
      accentText: "#E6C18B",
      ink: "#18201E",
      ink2: "#4A5653",
      mute: "#76837F",
      brand: "#1B5E55",
      accent: "#C65D3B",
      surface2: "#F3F1EA",
      line: "rgba(24, 32, 30, 0.10)"
    },
    ink: {
      id: "ink",
      label: "松墨夜",
      dot: "#182120",
      cardBg: "#182120",
      headerA: "#213A36",
      headerB: "#12211F",
      headerInk: "#EEF2F0",
      headerSub: "rgba(238, 242, 240, 0.74)",
      accentText: "#E6C18B",
      ink: "#EEF2F0",
      ink2: "#B5C0BC",
      mute: "#83918D",
      brand: "#4FB3A4",
      accent: "#E0815F",
      surface2: "#222E2C",
      line: "rgba(238, 242, 240, 0.12)"
    },
    paper: {
      id: "paper",
      label: "暖纸版",
      dot: "#C65D3B",
      cardBg: "#FAF8F3",
      headerA: "#F2ECE0",
      headerB: "#EAE2D3",
      headerInk: "#18201E",
      headerSub: "#5A6561",
      accentText: "#C65D3B",
      ink: "#18201E",
      ink2: "#4A5653",
      mute: "#76837F",
      brand: "#1B5E55",
      accent: "#C65D3B",
      surface2: "#EFECE4",
      line: "rgba(24, 32, 30, 0.11)"
    }
  };

  var FONT_SERIF = '"Songti SC", "Noto Serif CJK SC", "STSong", Georgia, serif';
  var FONT_SANS = '-apple-system, "HarmonyOS Sans SC", "MiSans", "PingFang SC", sans-serif';

  /* ------------------------------------------------------------------ */
  /* 5. 高清卡片绘制（720px 宽，2× Retina，WYSIWYG）                      */
  /* ------------------------------------------------------------------ */
  function renderCardCanvas(opts) {
    var mode = opts.mode || "map";
    var theme = CARD_THEMES[opts.themeId || "pine"] || CARD_THEMES.pine;
    var W = 720;

    if (mode === "recap") {
      return renderRecapCanvas(W, opts, theme);
    }
    if (mode === "spot" && opts.spot) {
      return renderSpotCanvas(W, opts, theme);
    }
    if (mode === "private") {
      return renderPrivateCanvas(W, opts, theme);
    }
    return renderMapCanvas(W, opts, theme);
  }

  function renderMapCanvas(W, opts, theme) {
    var spots = getRealSpots().slice();
    spots.sort(function (a, b) {
      return (Number(b.hot_score || 0) - Number(a.hot_score || 0))
        || (Number(b.avg_rating || 0) - Number(a.avg_rating || 0));
    });
    var top3 = spots.slice(0, 3);
    var totalCount = getTotalSpotCount();
    var shareUrl = opts.url || (SITE_ORIGIN + "/");

    var imgPromises = top3.map(function (sp) {
      var art = CAT_ART[sp.category] || CAT_ART.scenic;
      // 优先使用同源本地插画保证离线秒出且绝不跨域污染；若有同源上传图也自动加载
      var src = (sp.image_url && !/^https?:\/\//i.test(sp.image_url)) ? sp.image_url : art;
      return loadImg(src, art);
    });
    if (!top3.length) {
      imgPromises = [
        loadImg(CAT_ART.scenic),
        loadImg(CAT_ART.food),
        loadImg(CAT_ART.shopping)
      ];
    }

    return Promise.all(imgPromises).then(function (imgs) {
      var H = 850;
      var canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext("2d");

      // Outer rounded card
      ctx.fillStyle = theme.cardBg;
      roundRect(ctx, 0, 0, W, H, 40);
      ctx.fill();

      // Top brand header band
      var headH = 340;
      ctx.save();
      roundRect(ctx, 0, 0, W, headH, 40);
      ctx.rect(0, headH - 40, W, 40);
      ctx.clip();
      var grad = ctx.createLinearGradient(0, 0, W, headH);
      grad.addColorStop(0, theme.headerA);
      grad.addColorStop(1, theme.headerB);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, headH);
      // Decorative contour ring
      ctx.strokeStyle = theme.id === "paper" ? "rgba(27,94,85,0.08)" : "rgba(250,249,245,0.07)";
      ctx.lineWidth = 28;
      ctx.beginPath();
      ctx.arc(W - 44, headH + 14, 150, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Brand row
      ctx.fillStyle = theme.id === "paper" ? "rgba(27,94,85,0.12)" : "rgba(250,249,245,0.16)";
      roundRect(ctx, 42, 38, 42, 42, 12);
      ctx.fill();
      ctx.strokeStyle = theme.id === "paper" ? theme.brand : "#FAF9F5";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(50, 68);
      ctx.lineTo(59, 53);
      ctx.lineTo(66, 63);
      ctx.lineTo(71, 56);
      ctx.lineTo(77, 68);
      ctx.stroke();

      ctx.font = "600 24px " + FONT_SANS;
      ctx.fillStyle = theme.headerInk;
      ctx.fillText("清远社区共享地图", 98, 67);

      // Right count pill
      var badgeText = (totalCount > 0 ? totalCount : 60) + " 处真实收录";
      ctx.font = "600 21px " + FONT_SANS;
      var bw = ctx.measureText(badgeText).width + 32;
      ctx.fillStyle = theme.id === "paper" ? "rgba(198,93,59,0.13)" : "rgba(250,249,245,0.14)";
      roundRect(ctx, W - 42 - bw, 40, bw, 38, 19);
      ctx.fill();
      ctx.fillStyle = theme.accentText;
      ctx.fillText(badgeText, W - 42 - bw + 16, 66);

      // Serif headline
      ctx.font = "700 46px " + FONT_SERIF;
      ctx.fillStyle = theme.headerInk;
      ctx.fillText("把清远的", 42, 154);
      var w1 = ctx.measureText("把清远的").width;
      ctx.fillStyle = theme.accentText;
      ctx.fillText("好地方", 42 + w1, 154);
      ctx.fillStyle = theme.headerInk;
      ctx.fillText("交给大家。", 42, 214);

      // Subtitle
      ctx.font = "400 23px " + FONT_SANS;
      ctx.fillStyle = theme.headerSub;
      var subLines = wrapLines(ctx, "北江山水、老城炭火与社区私藏去处，由清远本地人共同维护", W - 84, 2);
      subLines.forEach(function (line, i) {
        ctx.fillText(line, 42, 266 + i * 34);
      });

      // 3-spot thumbnail strip
      var cardY = 376;
      var gap = 18;
      var cw = Math.floor((W - 84 - gap * 2) / 3);
      var ch = 224;
      var fallbackNames = ["清远北江风物", "老城地道美食", "清城热门商圈"];
      for (var i = 0; i < 3; i++) {
        var cx = 42 + i * (cw + gap);
        ctx.fillStyle = theme.surface2;
        roundRect(ctx, cx, cardY, cw, ch, 22);
        ctx.fill();
        drawCoverImg(ctx, imgs[i], cx, cardY, cw, 154, 22);
        // Clean bottom radius seam
        ctx.fillStyle = theme.surface2;
        ctx.fillRect(cx, cardY + 140, cw, 20);

        var spName = (top3[i] && top3[i].name) ? top3[i].name : fallbackNames[i];
        var spCat = (top3[i] && CAT_LABEL[top3[i].category]) ? CAT_LABEL[top3[i].category] : "清远";
        ctx.font = "700 22px " + FONT_SANS;
        ctx.fillStyle = theme.ink;
        ctx.fillText(trimText(ctx, spName, cw - 24), cx + 12, cardY + 186);
        ctx.font = "500 18px " + FONT_SANS;
        ctx.fillStyle = theme.mute;
        ctx.fillText(spCat, cx + 12, cardY + 212);
      }

      // Dashed divider
      ctx.save();
      ctx.setLineDash([8, 8]);
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(42, 646);
      ctx.lineTo(W - 42, 646);
      ctx.stroke();
      ctx.restore();

      // Footer metrics + scannable QR
      ctx.font = "700 25px " + FONT_SANS;
      ctx.fillStyle = theme.ink;
      ctx.fillText("覆盖 ", 42, 720);
      var fw = ctx.measureText("覆盖 ").width;
      ctx.fillStyle = theme.brand;
      ctx.fillText("6 大分类", 42 + fw, 720);
      var fw2 = ctx.measureText("6 大分类").width;
      ctx.fillStyle = theme.ink;
      ctx.fillText(" · 开放浏览", 42 + fw + fw2, 720);

      ctx.font = "500 21px " + FONT_SANS;
      ctx.fillStyle = theme.mute;
      ctx.fillText("qymap.pages.dev", 42, 758);

      var qrSize = 128;
      var qrX = W - 42 - qrSize;
      var qrY = 674;
      QR.drawToCanvas(ctx, shareUrl, qrX, qrY, qrSize, "#18201E", "#FFFFFF");
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      roundRect(ctx, qrX, qrY, qrSize, qrSize, 12);
      ctx.stroke();

      ctx.textAlign = "right";
      ctx.font = "700 21px " + FONT_SANS;
      ctx.fillStyle = theme.ink2;
      ctx.fillText("扫码打开地图", qrX - 18, 728);
      ctx.font = "400 18px " + FONT_SANS;
      ctx.fillStyle = theme.mute;
      ctx.fillText("微信浏览器直达", qrX - 18, 758);
      ctx.textAlign = "left";

      return { canvas: canvas, dataUrl: safeToDataUrl(canvas), shareUrl: shareUrl };
    });
  }

  function renderPrivateCanvas(W, opts, theme) {
    var mapInfo = opts.map || getFirstPrivateMapSummary();
    var spots = Array.isArray(opts.spots) ? opts.spots : [];
    var title = (mapInfo && mapInfo.name) ? mapInfo.name : "我的清远私人地图";
    var desc = (mapInfo && mapInfo.description) ? mapInfo.description : "精选的清远顺路去处清单，扫码即可在地图上查看路线并一键导航。";
    var shareUrl = opts.url || ((mapInfo && mapInfo.share_token) ? (SITE_ORIGIN + "/shared.html?t=" + mapInfo.share_token) : (SITE_ORIGIN + "/"));
    var shown = spots.slice(0, 4);
    var count = spots.length || (mapInfo ? Number(mapInfo.spot_count || 0) : 0);

    var H = 820;
    var canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext("2d");

    ctx.fillStyle = theme.cardBg;
    roundRect(ctx, 0, 0, W, H, 40);
    ctx.fill();

    // Header band
    var headH = 266;
    ctx.save();
    roundRect(ctx, 0, 0, W, headH, 40);
    ctx.rect(0, headH - 40, W, 40);
    ctx.clip();
    var grad = ctx.createLinearGradient(0, 0, W, headH);
    grad.addColorStop(0, theme.headerA);
    grad.addColorStop(1, theme.headerB);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, headH);
    ctx.restore();

    ctx.font = "600 22px " + FONT_SANS;
    ctx.fillStyle = theme.accentText;
    ctx.fillText("清远社区共享地图 · 私人地点清单", 42, 66);

    ctx.font = "700 40px " + FONT_SERIF;
    ctx.fillStyle = theme.headerInk;
    ctx.fillText(trimText(ctx, title, W - 84), 42, 134);

    ctx.font = "400 22px " + FONT_SANS;
    ctx.fillStyle = theme.headerSub;
    wrapLines(ctx, desc, W - 84, 2).forEach(function (ln, idx) {
      ctx.fillText(ln, 42, 182 + idx * 32);
    });

    // Stop list preview
    var listY = 304;
    if (shown.length) {
      shown.forEach(function (sp, idx) {
        var ry = listY + idx * 72;
        ctx.fillStyle = theme.surface2;
        roundRect(ctx, 42, ry, W - 84, 58, 16);
        ctx.fill();

        ctx.fillStyle = idx === 1 ? theme.accent : theme.brand;
        ctx.beginPath();
        ctx.arc(76, ry + 29, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = "700 20px " + FONT_SANS;
        ctx.fillStyle = "#FAF9F5";
        ctx.textAlign = "center";
        ctx.fillText(String(idx + 1), 76, ry + 36);
        ctx.textAlign = "left";

        ctx.font = "700 23px " + FONT_SANS;
        ctx.fillStyle = theme.ink;
        ctx.fillText(trimText(ctx, sp.name || "清远点位", 360), 108, ry + 37);

        var cat = CAT_LABEL[sp.category] || "点位";
        ctx.textAlign = "right";
        ctx.font = "500 20px " + FONT_SANS;
        ctx.fillStyle = theme.mute;
        ctx.fillText(cat, W - 62, ry + 36);
        ctx.textAlign = "left";
      });
    } else {
      ctx.fillStyle = theme.surface2;
      roundRect(ctx, 42, listY, W - 84, 150, 20);
      ctx.fill();
      ctx.font = "600 24px " + FONT_SANS;
      ctx.fillStyle = theme.ink;
      ctx.fillText(count > 0 ? ("共收录 " + count + " 处清远去处") : "登录后在「私人地图」选择一张清单分享", 70, listY + 68);
      ctx.font = "400 20px " + FONT_SANS;
      ctx.fillStyle = theme.mute;
      ctx.fillText("开启只读分享后，好友扫码即可查看路线并一键导航", 70, listY + 108);
    }

    // Divider
    ctx.save();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(42, 624);
    ctx.lineTo(W - 42, 624);
    ctx.stroke();
    ctx.restore();

    ctx.font = "700 24px " + FONT_SANS;
    ctx.fillStyle = theme.ink;
    ctx.fillText(count > 0 ? ("清单共 " + count + " 站 · 只读公开") : "清远私人清单分享", 42, 694);
    ctx.font = "500 20px " + FONT_SANS;
    ctx.fillStyle = theme.mute;
    ctx.fillText(mapInfo && mapInfo.shared ? "已生成专属只读链接" : "支持微信与浏览器直接查看", 42, 732);

    var qrSize = 128;
    var qrX = W - 42 - qrSize;
    var qrY = 650;
    QR.drawToCanvas(ctx, shareUrl, qrX, qrY, qrSize, "#18201E", "#FFFFFF");
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    roundRect(ctx, qrX, qrY, qrSize, qrSize, 12);
    ctx.stroke();

    return Promise.resolve({ canvas: canvas, dataUrl: safeToDataUrl(canvas), shareUrl: shareUrl });
  }

  function renderSpotCanvas(W, opts, theme) {
    var spot = opts.spot || {};
    var cat = CAT_LABEL[spot.category] || "清远好去处";
    var art = CAT_ART[spot.category] || CAT_ART.scenic;
    var src = (spot.image_url && !/^https?:\/\//i.test(spot.image_url)) ? spot.image_url : art;
    var shareUrl = opts.url || (SITE_ORIGIN + "/?spot=" + encodeURIComponent(String(spot.id || "")));

    return loadImg(src, art).then(function (img) {
      var H = 820;
      var canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      var ctx = canvas.getContext("2d");

      ctx.fillStyle = theme.cardBg;
      roundRect(ctx, 0, 0, W, H, 40);
      ctx.fill();

      // Top hero photo / illustration
      drawCoverImg(ctx, img, 32, 32, W - 64, 340, 28);

      // Category tag pill on image
      ctx.fillStyle = "rgba(24, 32, 30, 0.72)";
      roundRect(ctx, 56, 56, 98, 42, 21);
      ctx.fill();
      ctx.font = "600 21px " + FONT_SANS;
      ctx.fillStyle = "#FAF9F5";
      ctx.textAlign = "center";
      ctx.fillText(cat, 105, 84);
      ctx.textAlign = "left";

      // Rating pill if present
      if (Number(spot.review_count || 0) > 0 && Number(spot.avg_rating || 0) > 0) {
        var rTxt = Number(spot.avg_rating).toFixed(1) + " ★";
        ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
        roundRect(ctx, W - 154, 314, 100, 38, 19);
        ctx.fill();
        ctx.font = "700 21px " + FONT_SANS;
        ctx.fillStyle = "#18201E";
        ctx.textAlign = "center";
        ctx.fillText(rTxt, W - 104, 340);
        ctx.textAlign = "left";
      }

      // Spot details
      ctx.font = "700 38px " + FONT_SERIF;
      ctx.fillStyle = theme.ink;
      ctx.fillText(trimText(ctx, spot.name || "清远地点", W - 84), 42, 434);

      ctx.font = "500 22px " + FONT_SANS;
      ctx.fillStyle = theme.brand;
      ctx.fillText(trimText(ctx, "地址 · " + (spot.address || "清远市"), W - 84), 42, 476);

      ctx.font = "400 22px " + FONT_SANS;
      ctx.fillStyle = theme.ink2;
      var desc = spot.description || "由清远社区成员推荐的真实点位，扫码即可在地图查看位置与社区点评。";
      wrapLines(ctx, desc, W - 84, 3).forEach(function (ln, idx) {
        ctx.fillText(ln, 42, 522 + idx * 34);
      });

      // Divider
      ctx.save();
      ctx.setLineDash([8, 8]);
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(42, 636);
      ctx.lineTo(W - 42, 636);
      ctx.stroke();
      ctx.restore();

      ctx.font = "700 24px " + FONT_SANS;
      ctx.fillStyle = theme.ink;
      ctx.fillText("清远社区共享地图 · 地点明信片", 42, 706);
      ctx.font = "400 20px " + FONT_SANS;
      ctx.fillStyle = theme.mute;
      ctx.fillText("扫码查看点位详情、评分与一键导航", 42, 742);

      var qrSize = 122;
      QR.drawToCanvas(ctx, shareUrl, W - 42 - qrSize, 662, qrSize, "#18201E", "#FFFFFF");
      return { canvas: canvas, dataUrl: safeToDataUrl(canvas), shareUrl: shareUrl };
    });
  }

  function renderRecapCanvas(W, opts, theme) {
    var recap = opts.recap || readLatestLuminaRecap();
    var shareUrl = opts.url || (SITE_ORIGIN + "/");
    var isDark = theme.id === "ink";
    var bg = isDark ? "#182120" : "#FAF8F3";
    var cardBox = isDark ? "#222E2C" : "#FFFFFF";
    var ink = isDark ? "#EEF2F0" : "#18201E";
    var mute = isDark ? "#8A9994" : "#76837F";
    var brand = isDark ? "#4FB3A4" : "#1B5E55";
    var accent = isDark ? "#E0815F" : "#C65D3B";

    var stops = (recap && Array.isArray(recap.stops) && recap.stops.length)
      ? recap.stops.slice(0, 5)
      : [];

    var H = stops.length ? (660 + stops.length * 56) : 740;
    var canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext("2d");

    ctx.fillStyle = bg;
    roundRect(ctx, 0, 0, W, H, 40);
    ctx.fill();

    // Header
    ctx.font = "700 21px " + FONT_SANS;
    ctx.fillStyle = brand;
    ctx.fillText("清远同行 · 出行记录单", 42, 62);

    var rTitle = (recap && recap.title) ? recap.title : "Lumina 同行复盘卡";
    ctx.font = "700 38px " + FONT_SERIF;
    ctx.fillStyle = ink;
    ctx.fillText(trimText(ctx, rTitle, W - 210), 42, 118);

    var dateLine = (recap && recap.date ? recap.date : new Date().toISOString().slice(0, 10))
      + (recap && recap.partySize ? (" · " + recap.partySize + " 人同行") : " · 清远本地出行");
    ctx.font = "500 21px " + FONT_SANS;
    ctx.fillStyle = mute;
    ctx.fillText(dateLine, 42, 156);

    // Tilted terracotta stamp
    ctx.save();
    ctx.translate(W - 96, 98);
    ctx.rotate(0.06);
    ctx.strokeStyle = isDark ? "rgba(224,129,95,0.55)" : "rgba(198,93,59,0.48)";
    ctx.lineWidth = 3;
    roundRect(ctx, -50, -40, 100, 80, 16);
    ctx.stroke();
    ctx.font = "800 22px " + FONT_SANS;
    ctx.fillStyle = accent;
    ctx.textAlign = "center";
    ctx.fillText("顺利", 0, -4);
    ctx.fillText("归程", 0, 26);
    ctx.restore();
    ctx.textAlign = "left";

    // Dashed rule
    ctx.save();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(42, 186);
    ctx.lineTo(W - 42, 186);
    ctx.stroke();
    ctx.restore();

    // 3 KPI boxes
    var kpis = [
      { v: (stops.length || (recap && recap.stopCount) || 0) + " 站", k: "实际完成" },
      { v: (recap && recap.perPersonYuan != null) ? ("¥" + recap.perPersonYuan) : "待记录", k: "人均花费" },
      { v: (recap && recap.returnTime) ? recap.returnTime : "按时返程", k: "返程状态" }
    ];
    var kw = Math.floor((W - 84 - 28) / 3);
    kpis.forEach(function (item, idx) {
      var kx = 42 + idx * (kw + 14);
      ctx.fillStyle = cardBox;
      roundRect(ctx, kx, 212, kw, 104, 22);
      ctx.fill();
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.font = "800 30px " + FONT_SANS;
      ctx.fillStyle = ink;
      ctx.fillText(trimText(ctx, item.v, kw - 28), kx + 18, 262);
      ctx.font = "500 19px " + FONT_SANS;
      ctx.fillStyle = mute;
      ctx.fillText(item.k, kx + 18, 296);
    });

    // Numbered stops timeline
    var sy = 352;
    if (stops.length) {
      stops.forEach(function (st, idx) {
        var rowY = sy + idx * 56;
        ctx.fillStyle = idx === 1 ? accent : brand;
        ctx.beginPath();
        ctx.arc(58, rowY + 18, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = "800 19px " + FONT_SANS;
        ctx.fillStyle = "#FAF9F5";
        ctx.textAlign = "center";
        ctx.fillText(String(idx + 1), 58, rowY + 25);
        ctx.textAlign = "left";

        ctx.font = "700 24px " + FONT_SANS;
        ctx.fillStyle = ink;
        ctx.fillText(trimText(ctx, st.name, 380), 90, rowY + 26);

        ctx.textAlign = "right";
        ctx.font = "500 21px " + FONT_SANS;
        ctx.fillStyle = mute;
        ctx.fillText(trimText(ctx, st.meta || "", 190), W - 42, rowY + 26);
        ctx.textAlign = "left";
      });
    } else {
      ctx.fillStyle = cardBox;
      roundRect(ctx, 42, sy, W - 84, 104, 20);
      ctx.fill();
      ctx.font = "600 23px " + FONT_SANS;
      ctx.fillStyle = ink;
      ctx.fillText("暂未生成 Lumina 同行行程记录", 68, sy + 46);
      ctx.font = "400 19px " + FONT_SANS;
      ctx.fillStyle = mute;
      ctx.fillText("在底部「同行」生成路线并完成出行后，这里会自动汇总复盘卡片", 68, sy + 82);
    }

    // Privacy shield strip
    var privY = stops.length ? (sy + stops.length * 56 + 18) : (sy + 126);
    ctx.fillStyle = isDark ? "rgba(79,179,164,0.16)" : "rgba(27,94,85,0.10)";
    roundRect(ctx, 42, privY, W - 84, 52, 16);
    ctx.fill();
    ctx.font = "600 20px " + FONT_SANS;
    ctx.fillStyle = brand;
    ctx.fillText("✓ 已自动脱敏 · 隐藏成员姓名、聊天记录与详细位置轨迹", 62, privY + 33);

    // Bottom divider + QR
    var footY = privY + 76;
    ctx.save();
    ctx.setLineDash([8, 8]);
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(42, footY);
    ctx.lineTo(W - 42, footY);
    ctx.stroke();
    ctx.restore();

    ctx.font = "700 24px " + FONT_SANS;
    ctx.fillStyle = ink;
    ctx.fillText("清远社区共享地图 · Lumina", 42, footY + 64);
    ctx.font = "400 20px " + FONT_SANS;
    ctx.fillStyle = mute;
    ctx.fillText("扫码打开清远地图，规划同款行程", 42, footY + 100);

    var qrSize = 112;
    QR.drawToCanvas(ctx, shareUrl, W - 42 - qrSize, footY + 24, qrSize, "#18201E", "#FFFFFF");
    return Promise.resolve({ canvas: canvas, dataUrl: safeToDataUrl(canvas), shareUrl: shareUrl });
  }

  /* ------------------------------------------------------------------ */
  /* 6. 底部统一分享面板 DOM & 样式（浅色/深色自动适配）                   */
  /* ------------------------------------------------------------------ */
  var cssInjected = false;
  function ensureStyles() {
    if (cssInjected) return;
    cssInjected = true;
    var style = document.createElement("style");
    style.id = "qyShareSheetStyles";
    style.textContent = [
      ".qy-ss-mask{position:fixed;inset:0;z-index:1180;background:rgba(16,22,21,.48);display:flex;align-items:flex-end;justify-content:center;animation:qySsFade .18s ease}",
      ".qy-ss-mask[hidden]{display:none!important}",
      "@keyframes qySsFade{from{opacity:0}to{opacity:1}}",
      "@keyframes qySsRise{from{transform:translateY(28px);opacity:.4}to{transform:translateY(0);opacity:1}}",
      ".qy-ss-sheet{width:100%;max-width:460px;max-height:92vh;overflow-y:auto;-webkit-overflow-scrolling:touch;background:var(--qy-bg-solid,#f6f5f0);color:var(--qy-ink,#18201e);border-radius:26px 26px 0 0;border-top:1px solid var(--qy-hairline,rgba(24,32,30,.1));box-shadow:0 -16px 40px rgba(16,22,21,.22);padding:10px 18px calc(22px + var(--qy-safe-bottom,0px));display:flex;flex-direction:column;gap:12px;animation:qySsRise .22s cubic-bezier(.22,1,.36,1)}",
      ".qy-ss-handle{width:36px;height:4px;border-radius:999px;background:rgba(128,140,136,.32);margin:0 auto -2px;flex:none}",
      ".qy-ss-head{display:flex;align-items:center;justify-content:space-between;gap:8px}",
      ".qy-ss-title{margin:0;font-size:16px;font-weight:700;color:var(--qy-ink,#18201e)}",
      ".qy-ss-close{width:32px;height:32px;border-radius:50%;border:1px solid var(--qy-hairline,rgba(24,32,30,.1));background:var(--qy-surface,#fff);color:var(--qy-ink-2,#4a5653);display:grid;place-items:center;cursor:pointer}",
      ".qy-ss-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;padding:4px;border-radius:14px;background:var(--qy-surface-2,#efece4)}",
      ".qy-ss-tabs[hidden]{display:none!important}",
      ".qy-ss-tab{border:0;border-radius:10px;padding:7px 4px;background:transparent;color:var(--qy-mute,#76837f);font-size:12.5px;font-weight:600;cursor:pointer;transition:background .16s,color .16s}",
      ".qy-ss-tab.is-on{background:var(--qy-surface,#fff);color:var(--qy-brand,#1b5e55);box-shadow:0 2px 6px rgba(24,32,30,.08)}",
      ".qy-ss-preview{display:flex;justify-content:center;padding:2px 6px}",
      ".qy-ss-preview-img{width:100%;max-width:320px;height:auto;border-radius:20px;box-shadow:0 12px 30px rgba(19,68,61,.16),0 2px 6px rgba(24,32,30,.08);display:block;background:var(--qy-surface,#fff)}",
      ".qy-ss-themes{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px}",
      ".qy-ss-themes-lb{font-size:12px;font-weight:600;color:var(--qy-ink-2,#4a5653)}",
      ".qy-ss-swatches{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}",
      ".qy-ss-sw{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:999px;background:var(--qy-surface,#fff);border:1px solid var(--qy-hairline,rgba(24,32,30,.1));color:var(--qy-ink-2,#4a5653);font-size:11.5px;font-weight:600;cursor:pointer}",
      ".qy-ss-sw.is-on{border-color:var(--qy-brand,#1b5e55);background:var(--qy-brand-soft,rgba(27,94,85,.10));color:var(--qy-brand,#1b5e55)}",
      ".qy-ss-sw i{width:9px;height:9px;border-radius:50%;display:inline-block}",
      ".qy-ss-acts{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}",
      ".qy-ss-act{display:flex;flex-direction:column;align-items:center;gap:6px;padding:11px 4px 10px;border-radius:16px;background:var(--qy-surface,#fff);border:1px solid var(--qy-hairline,rgba(24,32,30,.1));box-shadow:var(--qy-card-shadow,0 2px 8px rgba(0,0,0,.05));cursor:pointer;color:var(--qy-ink,#18201e);transition:transform .14s}",
      ".qy-ss-act:active{transform:scale(.96)}",
      ".qy-ss-act-ic{width:36px;height:36px;border-radius:12px;display:grid;place-items:center;background:var(--qy-brand-soft,rgba(27,94,85,.10));color:var(--qy-brand,#1b5e55)}",
      ".qy-ss-act.is-pri .qy-ss-act-ic{background:var(--qy-brand,#1b5e55);color:#faf9f5}",
      "html[data-qy-dark=\"1\"] .qy-ss-act.is-pri .qy-ss-act-ic{color:#0d1615}",
      ".qy-ss-act.is-wx .qy-ss-act-ic{background:rgba(31,148,86,.12);color:#1a7f49}",
      ".qy-ss-act span{font-size:11.5px;font-weight:600}",
      ".qy-ss-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;border-radius:14px;background:var(--qy-surface,#fff);border:1px solid var(--qy-hairline,rgba(24,32,30,.1));font-size:12px;color:var(--qy-ink-2,#4a5653)}",
      ".qy-ss-foot-txt{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      ".qy-ss-foot-btn{border:0;background:none;padding:2px 0;color:var(--qy-brand,#1b5e55);font-size:12px;font-weight:700;cursor:pointer;flex:none}",
      ".qy-ss-foot-btn.is-danger{color:#c0392b}"
    ].join("");
    document.head.appendChild(style);
  }

  var stateSheet = {
    open: false,
    mode: "map",
    themeId: "pine",
    spot: null,
    map: null,
    spots: [],
    recap: null,
    url: "",
    title: "清远社区共享地图",
    text: "",
    dataUrl: "",
    onRevokeShare: null,
    onCreateShare: null
  };

  function toast(msg) {
    try { if (typeof showToast === "function") { showToast(msg); return; } } catch (e) { }
    try { if (typeof window.toast === "function") { window.toast(msg); return; } } catch (e) { }
  }

  function copyText(text, okMsg) {
    var val = String(text || "");
    if (!val) return;
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = val;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { }
        if (ta.parentNode) ta.parentNode.removeChild(ta);
        toast(ok ? (okMsg || "已复制到剪贴板") : "复制失败，请手动复制");
      } catch (e) { toast("复制失败"); }
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).then(function () { toast(okMsg || "已复制到剪贴板"); }, fallback);
        return;
      }
    } catch (e) { }
    fallback();
  }

  function buildShareText() {
    var url = stateSheet.url || (SITE_ORIGIN + "/");
    if (stateSheet.mode === "spot" && stateSheet.spot) {
      return "推荐一个清远好去处「" + stateSheet.spot.name + "」" + (stateSheet.spot.address ? "（" + stateSheet.spot.address + "）" : "") + "，在清远社区共享地图查看：" + url;
    }
    if (stateSheet.mode === "private" && stateSheet.map) {
      return "分享给你我的清远私人地图「" + stateSheet.map.name + "」，打开即可看路线和一键导航：" + url;
    }
    if (stateSheet.mode === "recap") {
      if (stateSheet.text) return stateSheet.text;
      var rc = stateSheet.recap || readLatestLuminaRecap();
      if (rc) {
        return "【清远同行复盘】" + rc.title + " · 共 " + rc.stopCount + " 站" + (rc.perPersonYuan != null ? " · 人均 ¥" + rc.perPersonYuan : "") + "（已脱敏）：" + url;
      }
    }
    return "我在用「清远社区共享地图」发现清远值得去的好地方，推荐给你：" + url;
  }

  function ensureModal() {
    var mask = document.getElementById("qyShareSheetMask");
    if (mask) return mask;
    ensureStyles();
    mask = document.createElement("div");
    mask.id = "qyShareSheetMask";
    mask.className = "qy-ss-mask";
    mask.hidden = true;
    mask.innerHTML =
      '<div class="qy-ss-sheet" role="dialog" aria-modal="true" aria-label="分享给好友">' +
        '<div class="qy-ss-handle"></div>' +
        '<div class="qy-ss-head">' +
          '<h3 class="qy-ss-title" id="qySsTitle">分享给好友</h3>' +
          '<button class="qy-ss-close" id="qySsClose" type="button" aria-label="关闭"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg></button>' +
        '</div>' +
        '<div class="qy-ss-tabs" id="qySsTabs" role="tablist">' +
          '<button class="qy-ss-tab is-on" type="button" data-ss-mode="map">地图卡片</button>' +
          '<button class="qy-ss-tab" type="button" data-ss-mode="private">私人清单</button>' +
          '<button class="qy-ss-tab" type="button" data-ss-mode="recap">行程复盘</button>' +
        '</div>' +
        '<div class="qy-ss-preview"><img class="qy-ss-preview-img" id="qySsImg" alt="分享卡片预览"></div>' +
        '<div class="qy-ss-themes">' +
          '<span class="qy-ss-themes-lb">卡片风格</span>' +
          '<div class="qy-ss-swatches" id="qySsSwatches">' +
            '<button class="qy-ss-sw is-on" type="button" data-ss-theme="pine"><i style="background:#1B5E55"></i>北江青岚</button>' +
            '<button class="qy-ss-sw" type="button" data-ss-theme="ink"><i style="background:#182120"></i>松墨夜</button>' +
            '<button class="qy-ss-sw" type="button" data-ss-theme="paper"><i style="background:#C65D3B"></i>暖纸版</button>' +
          '</div>' +
        '</div>' +
        '<div class="qy-ss-acts">' +
          '<button class="qy-ss-act is-pri" id="qySsSave" type="button"><span class="qy-ss-act-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></span><span>保存图片</span></button>' +
          '<button class="qy-ss-act is-wx" id="qySsWechat" type="button"><span class="qy-ss-act-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg></span><span>发给好友</span></button>' +
          '<button class="qy-ss-act" id="qySsSystem" type="button"><span class="qy-ss-act-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg></span><span>系统分享</span></button>' +
          '<button class="qy-ss-act" id="qySsCopy" type="button"><span class="qy-ss-act-ic"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></span><span id="qySsCopyLb">复制链接</span></button>' +
        '</div>' +
        '<div class="qy-ss-foot" id="qySsFoot">' +
          '<span class="qy-ss-foot-txt" id="qySsFootTxt">当前分享：清远社区共享地图首页</span>' +
          '<button class="qy-ss-foot-btn" id="qySsFootAction" type="button" hidden>预览只读页 ›</button>' +
          '<button class="qy-ss-foot-btn is-danger" id="qySsFootRevoke" type="button" hidden>撤销链接</button>' +
        '</div>' +
      '</div>';

    mask.addEventListener("click", function (e) {
      if (e.target === mask) close();
    });
    mask.querySelector("#qySsClose").addEventListener("click", close);

    mask.querySelector("#qySsTabs").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-ss-mode]");
      if (!btn) return;
      stateSheet.mode = btn.getAttribute("data-ss-mode") || "map";
      refreshView();
    });

    mask.querySelector("#qySsSwatches").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-ss-theme]");
      if (!btn) return;
      stateSheet.themeId = btn.getAttribute("data-ss-theme") || "pine";
      refreshView();
    });

    mask.querySelector("#qySsSave").addEventListener("click", function () {
      if (!stateSheet.dataUrl) { toast("卡片生成中，请稍候"); return; }
      if (window.Android && typeof window.Android.saveImage === "function") {
        window.Android.saveImage(stateSheet.title || "清远社区共享地图", stateSheet.dataUrl);
        return;
      }
      try {
        var a = document.createElement("a");
        a.href = stateSheet.dataUrl;
        a.download = "qymap-share-card.png";
        a.click();
        toast("已开始下载分享卡片");
      } catch (e) { toast("保存失败，请长按图片保存"); }
    });

    function dispatchImageShare(pkg) {
      if (stateSheet.dataUrl && window.Android && typeof window.Android.shareImage === "function") {
        window.Android.shareImage(pkg || "", stateSheet.title || "清远社区共享地图", stateSheet.dataUrl);
        return;
      }
      var text = buildShareText();
      if (window.Android && typeof window.Android.shareTo === "function" && pkg) {
        window.Android.shareTo(pkg, stateSheet.title, text);
        return;
      }
      if (window.Android && typeof window.Android.shareText === "function") {
        window.Android.shareText(stateSheet.title, text);
        return;
      }
      if (navigator.share) {
        navigator.share({ title: stateSheet.title, text: text, url: stateSheet.url || SITE_ORIGIN }).catch(function () { });
        return;
      }
      copyText(text, "分享文案已复制");
    }

    mask.querySelector("#qySsWechat").addEventListener("click", function () { dispatchImageShare("com.tencent.mm"); });
    mask.querySelector("#qySsSystem").addEventListener("click", function () { dispatchImageShare(""); });
    mask.querySelector("#qySsCopy").addEventListener("click", function () {
      if (stateSheet.mode === "recap") {
        copyText(buildShareText(), "复盘摘要已复制");
      } else {
        copyText(stateSheet.url || buildShareText(), "分享链接已复制，发给好友即可查看");
      }
    });

    mask.querySelector("#qySsFootAction").addEventListener("click", function () {
      if (stateSheet.mode === "private" && stateSheet.url && stateSheet.url.indexOf("shared.html") !== -1) {
        try { window.open(stateSheet.url, "_blank", "noopener"); } catch (e) { location.href = stateSheet.url; }
        return;
      }
      if (stateSheet.mode === "private" && typeof stateSheet.onCreateShare === "function") {
        stateSheet.onCreateShare();
      }
    });

    mask.querySelector("#qySsFootRevoke").addEventListener("click", function () {
      if (typeof stateSheet.onRevokeShare === "function") {
        stateSheet.onRevokeShare();
      }
    });

    document.body.appendChild(mask);
    return mask;
  }

  function refreshView() {
    var mask = ensureModal();
    var titleEl = mask.querySelector("#qySsTitle");
    var tabsEl = mask.querySelector("#qySsTabs");
    var copyLb = mask.querySelector("#qySsCopyLb");
    var footTxt = mask.querySelector("#qySsFootTxt");
    var footAct = mask.querySelector("#qySsFootAction");
    var footRev = mask.querySelector("#qySsFootRevoke");

    var isSpot = stateSheet.mode === "spot";
    tabsEl.hidden = isSpot;
    if (titleEl) {
      titleEl.textContent = isSpot ? "分享地点明信片"
        : (stateSheet.mode === "recap" ? "分享行程复盘卡"
          : (stateSheet.mode === "private" ? "分享私人地点清单" : "分享给好友"));
    }
    if (copyLb) copyLb.textContent = stateSheet.mode === "recap" ? "复制文本" : "复制链接";

    var tabBtns = tabsEl.querySelectorAll("[data-ss-mode]");
    for (var i = 0; i < tabBtns.length; i++) {
      tabBtns[i].classList.toggle("is-on", tabBtns[i].getAttribute("data-ss-mode") === stateSheet.mode);
    }
    var swBtns = mask.querySelectorAll("[data-ss-theme]");
    for (var j = 0; j < swBtns.length; j++) {
      swBtns[j].classList.toggle("is-on", swBtns[j].getAttribute("data-ss-theme") === stateSheet.themeId);
    }

    // Footer status & preview link
    footAct.hidden = true;
    footRev.hidden = true;
    if (isSpot && stateSheet.spot) {
      footTxt.textContent = "地点：" + (stateSheet.spot.name || "");
    } else if (stateSheet.mode === "private") {
      var m = stateSheet.map || getFirstPrivateMapSummary();
      stateSheet.map = m;
      if (m && m.share_token) {
        stateSheet.url = SITE_ORIGIN + "/shared.html?t=" + m.share_token;
        footTxt.textContent = "清单：" + m.name;
        footAct.textContent = "预览只读页 ›";
        footAct.hidden = false;
        if (typeof stateSheet.onRevokeShare === "function") footRev.hidden = false;
      } else if (m) {
        stateSheet.url = SITE_ORIGIN + "/";
        footTxt.textContent = "清单「" + m.name + "」尚未开启只读链接";
        if (typeof stateSheet.onCreateShare === "function") {
          footAct.textContent = "生成只读链接 ›";
          footAct.hidden = false;
        }
      } else {
        stateSheet.url = SITE_ORIGIN + "/";
        footTxt.textContent = "前往底部「私人地图」可生成专属只读链接";
      }
    } else if (stateSheet.mode === "recap") {
      stateSheet.url = SITE_ORIGIN + "/";
      footTxt.textContent = "已自动隐藏成员姓名与群聊原话，放心分享";
    } else {
      stateSheet.url = SITE_ORIGIN + "/";
      footTxt.textContent = "当前分享：清远社区共享地图首页";
    }

    var reqSeq = ++refreshSeq;
    renderCardCanvas({
      mode: stateSheet.mode,
      themeId: stateSheet.themeId,
      spot: stateSheet.spot,
      map: stateSheet.map,
      spots: stateSheet.spots,
      recap: stateSheet.recap,
      url: stateSheet.url
    }).then(function (res) {
      if (reqSeq !== refreshSeq) return;
      stateSheet.dataUrl = res.dataUrl || "";
      if (res.shareUrl) stateSheet.url = res.shareUrl;
      var imgEl = mask.querySelector("#qySsImg");
      if (imgEl && stateSheet.dataUrl) imgEl.src = stateSheet.dataUrl;
    });
  }
  var refreshSeq = 0;

  function setChromeHidden(hidden) {
    try {
      var pzMask = document.getElementById("qyPzMask");
      if (!hidden && pzMask && !pzMask.hidden) return;
      if (window.Android && typeof window.Android.setChromeHidden === "function") {
        window.Android.setChromeHidden(Boolean(hidden));
      }
    } catch (e) { }
  }

  function open(opts) {
    opts = opts || {};
    stateSheet.mode = opts.mode || "map";
    stateSheet.spot = opts.spot || null;
    stateSheet.map = opts.map || null;
    stateSheet.spots = Array.isArray(opts.spots) ? opts.spots : [];
    stateSheet.recap = opts.recap || null;
    stateSheet.url = opts.url || "";
    stateSheet.title = opts.title || "清远社区共享地图";
    stateSheet.text = opts.text || "";
    stateSheet.onRevokeShare = typeof opts.onRevokeShare === "function" ? opts.onRevokeShare : null;
    stateSheet.onCreateShare = typeof opts.onCreateShare === "function" ? opts.onCreateShare : null;
    if (opts.themeId && CARD_THEMES[opts.themeId]) {
      stateSheet.themeId = opts.themeId;
    } else {
      var dark = document.documentElement.getAttribute("data-qy-dark") === "1";
      stateSheet.themeId = stateSheet.mode === "recap" ? "paper" : (dark ? "ink" : "pine");
    }
    var mask = ensureModal();
    mask.hidden = false;
    stateSheet.open = true;
    setChromeHidden(true);
    refreshView();
  }

  function close() {
    var mask = document.getElementById("qyShareSheetMask");
    if (mask) mask.hidden = true;
    if (stateSheet.open) setChromeHidden(false);
    stateSheet.open = false;
  }

  window.QYShareSheet = {
    open: open,
    close: close,
    isOpen: function () { return stateSheet.open; },
    encodeQR: QR.encode,
    drawQR: QR.drawToCanvas,
    renderRecapCanvas: function (recap, themeId) {
      return renderRecapCanvas(720, { recap: recap }, CARD_THEMES[themeId || "paper"] || CARD_THEMES.paper);
    }
  };
})();
