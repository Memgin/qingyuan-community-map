/* =====================================================================
 * Lumina 同行 v3.7.0 —— extensions/boot.js
 * 功能完整版用户入口与全流程接线：
 *  1) 统一首页（全部正式入口默认可见：AI智能规划 / 创建同行房间 / 加入同行房间 /
 *     继续行程 / 行程守护 / 出行账本 / 历史行程 / 偏好记忆 / 设备协同 / 路线与交通）
 *  2) 多模态输入（真实端侧中文 OCR + 系统语音 + 粘贴/手填 + 行编辑/合并拆分/说话人指派）
 *  3) 多人同行房间（建房/复制邀请码/加入/本机先解析勾选脱敏共享/汇总调真实只问一句/
 *     registerQuestion 定向追问/自动轮询收题 submitAnswer/重算发布/权威路线同步与离线队列）
 *  4) 路线与交通（步行/驾车、每段起终点/距离/耗时/来源、人工修改/恢复、地图投屏）
 *  5) 实时守护（开始/到达/记一笔/离开/延误/暂停/继续/预览采纳/撤销/结束并复盘）
 *  6) 偏好记忆、历史行程与真实双快照旅行复盘（含“按此路线再来一次”）
 *  7) 手机与设备双向协同（真实行程提醒与追问、手表回答在手机二次确认进入真实求解）
 * ===================================================================== */
(function () {
  "use strict";

  var NS = window.Lumina36 || {};
  if (!NS.flags || !NS.host) return;

  var flags = new NS.flags(window.localStorage);
  var host = new NS.host({ ui: window.LuminaV3UI, engine: window.LuminaV3Engine });
  var overlayRoot = null;
  var guardianBar = null;
  var guardianSession = null;
  var roomState = {
    client: null,
    inviteCode: null,
    pendingPublish: null,
    lastPublishedRevision: null,
    hostDecision: null,
    hostRoutePreview: null,
    hostBaseCtx: null,
    hostAnsweredMap: {}
  };
  var companionHub = null;
  var companionWatch = null;
  var companionPendingConfirm = null;

  /* ---------------- 公共辅助 ---------------- */
  function devMode() { return flags.isEnabled("dev_mode"); }

  function sharedToken() {
    try {
      if (window.location && window.location.origin === "https://qymap.pages.dev") {
        return window.localStorage.getItem("qingyuan-auth-token") || "";
      }
    } catch (e) { }
    return "";
  }

  function accountKey() {
    var token = sharedToken();
    if (!token) return null;
    var h = 5381;
    for (var i = 0; i < token.length; i++) { h = ((h << 5) + h + token.charCodeAt(i)) >>> 0; }
    return "acct_" + h.toString(16);
  }

  function currentTripContext() {
    var res = host.getTripContext ? host.getTripContext() : { ok: false };
    if (!res || !res.ok || !res.context) return null;
    return res.context;
  }

  function currentFinalSnapshot() {
    try { return host.getFinalRouteSnapshot(); } catch (e) { return null; }
  }

  function computeNextStop(snap) {
    if (!snap || !snap.route || !Array.isArray(snap.route.timeline)) return null;
    var done = (snap.ctx && Array.isArray(snap.ctx.completedStops)) ? snap.ctx.completedStops.length : 0;
    for (var i = done; i < snap.route.timeline.length; i++) {
      var st = snap.route.timeline[i];
      if (st && st.spotId) return st;
    }
    return null;
  }

  function fmtMin(m) {
    if (typeof m !== "number" || !isFinite(m)) return "待核实";
    var mm = Math.max(0, Math.round(m));
    var h = Math.floor(mm / 60) % 24;
    var r = mm % 60;
    return (h < 10 ? "0" : "") + h + ":" + (r < 10 ? "0" : "") + r;
  }

  function fmtYuan(fen) {
    if (typeof fen !== "number" || !isFinite(fen)) return "待核实";
    return "¥" + (fen / 100).toFixed(fen % 100 === 0 ? 0 : (fen % 10 === 0 ? 1 : 2));
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function fixtureBanner(body, text) {
    var b = document.createElement("div");
    b.className = "ext36-fixture-banner";
    b.textContent = "【模拟数据】" + text;
    body.appendChild(b);
  }

  /* ---------------- 入口定义（v3.7.0 正式入口全部默认可见；保留 entriesFor 纯函数兼容旧单测） ---------------- */
  var ENTRIES = [
    { key: "v37_plan", flag: "v31_import", icon: "✨", title: "AI智能规划", desc: "手填/OCR/语音 → 只问一句 → 路线", capability: "local" },
    { key: "v32_rooms_create", flag: "v32_rooms", icon: "🏠", title: "创建同行房间", desc: "建房生成邀请码 · 多人汇总规划", capability: "external" },
    { key: "v32_rooms_join", flag: "v32_rooms", icon: "🔑", title: "加入同行房间", desc: "输入邀请码 · 定向回答与同步", capability: "external" },
    { key: "v37_continue", flag: "v34_guardian", icon: "🧭", title: "继续行程", desc: "回到进行中行程与实时状态", capability: "local" },
    { key: "v34_guardian", flag: "v34_guardian", icon: "🛡️", title: "行程守护", desc: "到达/延误/动态调线/结束复盘", capability: "local" },
    { key: "v37_ledger", flag: "v34_guardian", icon: "💰", title: "出行账本", desc: "记一笔/分摊/部分退款/更正", capability: "local" },
    { key: "v37_history", flag: "v35_memory", icon: "🗂️", title: "历史行程", desc: "切换/重命名/复盘/再来一次", capability: "local" },
    { key: "v35_memory", flag: "v35_memory", icon: "🧠", title: "偏好记忆", desc: "主动保存偏好 · 地点可信度", capability: "local" },
    { key: "v36_companion", flag: "v36_companion", icon: "⌚", title: "设备协同", desc: "手表提醒与双向回答确认", capability: "external" },
    { key: "v33_matrix", flag: "v33_matrix", icon: "🛣️", title: "路线与交通", desc: "步行/驾车路段耗时与地图联动", capability: "local" },
    { key: "v31_import", flag: "v31_import", icon: "📥", title: "截图/语音导入", desc: "端侧中文 OCR · 语音 · 聊天整理", capability: "local" },
    { key: "v32_rooms", flag: "v32_rooms", icon: "🏠", title: "同行房间", desc: "多人同行房间", capability: "external" }
  ];

  // v3.7.0：正式入口默认启用（仅当开发者面板显式关闭某模块开关时才回退）
  function isFormalEntryEnabled(flagKey) {
    try {
      var raw = window.localStorage.getItem(NS.flags.STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed[flagKey] === "boolean") return parsed[flagKey];
      }
    } catch (e) { }
    return true;
  }

  window.Lumina36Boot = {
    flags: flags,
    host: host,
    ENTRIES: ENTRIES,
    entriesFor: function (isEnabled) {
      return ENTRIES.filter(function (e) { return isEnabled(e.flag); });
    },
    openEntry: openEntry,
    closeOverlay: closeOverlay,
    isOverlayOpen: function () { return !!overlayRoot; },
    refreshHome: ensureHomeCards,
    startGuardian: function () { openEntry("v34_guardian"); }
  };

  /* ---------------- 1. 统一 Lumina 首页（无行程 / 有进行中行程 + 9 大正式入口） ---------------- */
  function ensureHomeCards() {
    var existing = document.getElementById("ext36HomeCard");
    if (existing) existing.remove();

    var ui = window.LuminaV3UI;
    if (ui && typeof ui.loadDraft === "function" && !ui.getFinalRouteSnapshot()) {
      try { ui.loadDraft(); } catch (e) { }
    }
    var snap = currentFinalSnapshot();
    var st = ui && ui.getState ? ui.getState() : null;
    var hasActiveTrip = Boolean(snap && snap.route && st && st.tripStatus !== "finished");

    var card = document.createElement("div");
    card.className = "homeCard ext36-root";
    card.id = "ext36HomeCard";

    var html = "";
    if (hasActiveTrip) {
      var nextStop = computeNextStop(snap);
      var paidFen = typeof snap.route.spentTotalFen === "number" ? snap.route.spentTotalFen : (st.spentTotalFen || 0);
      var capFen = snap.ctx && typeof snap.ctx.groupBudgetTotalFen === "number" ? snap.ctx.groupBudgetTotalFen : null;
      var remBudgetTxt = capFen != null ? ("预算余 " + fmtYuan(capFen - (snap.route.totalGroupCostFen || paidFen))) : "未设预算上限";
      html += "<div class='ext37-hero'>" +
        "<div class='ext37-hero-title'>🧭 " + escapeHtml(st.tripTitle || "进行中的行程") + "（r" + snap.routeRevision + "）</div>" +
        "<div class='ext37-hero-meta'>" +
        "下一站：" + escapeHtml(nextStop ? nextStop.name : "已全部完成，准备返程") + "<br>" +
        "预计返回：" + fmtMin(snap.route.returnMin) + " · 已付 " + fmtYuan(paidFen) + " · " + escapeHtml(remBudgetTxt) +
        "</div>" +
        "<div class='ext37-hero-actions'>" +
        "<button class='ext37-hero-btn solid' data-entry='v37_continue'>继续行程</button>" +
        "<button class='ext37-hero-btn' id='ext37HeroMap'>看地图</button>" +
        "<button class='ext37-hero-btn' data-entry='v37_ledger'>记一笔</button>" +
        "<button class='ext37-hero-btn' data-entry='v34_guardian'>开始守护</button>" +
        "</div></div>";
    } else {
      html += "<div class='ext37-hero'>" +
        "<div class='ext37-hero-title'>✨ Lumina 同行 · 多人 AI 出行助手</div>" +
        "<div class='ext37-hero-meta'>拍张聊天截图、说句话或邀请同伴入房，「只问一句」帮你把多人分歧变成可执行路线。</div>" +
        "<div class='ext37-hero-actions'>" +
        "<button class='ext37-hero-btn solid' data-entry='v37_plan'>规划一次出行</button>" +
        "<button class='ext37-hero-btn' data-entry='v32_rooms_create'>创建同行房间</button>" +
        "<button class='ext37-hero-btn' data-entry='v32_rooms_join'>输入邀请码</button>" +
        "</div></div>";
    }

    var gridEntries = [
      { key: "v37_plan", icon: "✨", title: "AI智能规划", sub: "只问一句" },
      { key: "v32_rooms_create", icon: "🏠", title: "创建同行房间", sub: "生成邀请码" },
      { key: "v32_rooms_join", icon: "🔑", title: "加入同行房间", sub: "输入邀请码" },
      { key: "v37_continue", icon: "🧭", title: "继续行程", sub: hasActiveTrip ? "进行中" : "先建行程" },
      { key: "v34_guardian", icon: "🛡️", title: "行程守护", sub: "到达与延误" },
      { key: "v37_ledger", icon: "💰", title: "出行账本", sub: "分摊与退款" },
      { key: "v37_history", icon: "🗂️", title: "历史行程", sub: "复盘/再来" },
      { key: "v35_memory", icon: "🧠", title: "偏好记忆", sub: "主动保存" },
      { key: "v36_companion", icon: "⌚", title: "设备协同", sub: "手表提醒" }
    ];
    html += "<div class='ext37-grid'>";
    gridEntries.forEach(function (g) {
      html += "<button class='ext37-tile' data-entry='" + g.key + "'>" +
        "<span class='ext37-tile-icon'>" + g.icon + "</span>" +
        "<span>" + escapeHtml(g.title) + "</span>" +
        "<span class='ext37-tile-sub'>" + escapeHtml(g.sub) + "</span></button>";
    });
    html += "</div>";
    html += "<div style='display:flex;gap:8px;margin-top:10px;flex-wrap:wrap'>" +
      "<button class='ext36-btn' data-entry='v31_import' style='flex:1;min-height:42px;font-size:13px'>📷 截图OCR / 语音导入</button>" +
      "<button class='ext36-btn' data-entry='v33_matrix' style='flex:1;min-height:42px;font-size:13px'>🛣️ 路线与交通</button>" +
      "</div>";

    card.innerHTML = html;
    card.querySelectorAll("[data-entry]").forEach(function (btn) {
      btn.addEventListener("click", function () { openEntry(btn.getAttribute("data-entry")); });
    });
    var heroMap = card.querySelector("#ext37HeroMap");
    if (heroMap) {
      heroMap.addEventListener("click", function () {
        if (window.LuminaV3UI) window.LuminaV3UI.projectToMainMap();
      });
    }

    var v3Card = document.querySelector(".homeCard");
    if (v3Card && v3Card.parentNode) {
      v3Card.parentNode.insertBefore(card, v3Card);
    } else {
      document.body.appendChild(card);
    }
  }

  /* 开发者与高级开关（移至页尾“关于”内，不打扰普通用户） */
  function ensureFlagsPanel() {
    var panel = document.getElementById("ext36FlagsPanel");
    if (panel) panel.remove();
    panel = document.createElement("div");
    panel.className = "ext36-panel ext36-root ext36-footer-safe";
    panel.id = "ext36FlagsPanel";
    var html = "<h3>🧪 开发者设置与模块开关</h3>";
    Object.keys(flags.snapshot()).forEach(function (k) {
      var s = flags.snapshot()[k];
      var on = k === "dev_mode" ? flags.isEnabled(k) : isFormalEntryEnabled(k);
      html += "<div style='display:flex;align-items:center;justify-content:space-between;padding:6px 0'>" +
        "<span style='font-size:13.5px'>" + escapeHtml(s.label) + "</span>" +
        "<button class='ext36-btn sm ext36-flag-toggle' data-flag='" + k + "' style='min-height:38px;min-width:82px;width:auto;padding:4px 10px'>" +
        (on ? "已开启" : "已关闭") + "</button></div>";
    });
    html += "<div class='ext36-dim'>v3.7.0 正式功能默认开启；「开发测试模式」用于显式启用本地样例矩阵与模拟手表诊断工具。</div>";
    panel.innerHTML = html;
    panel.querySelectorAll(".ext36-flag-toggle").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var k = btn.getAttribute("data-flag");
        var cur = k === "dev_mode" ? flags.isEnabled(k) : isFormalEntryEnabled(k);
        flags.set(k, !cur);
        ensureFlagsPanel();
        ensureHomeCards();
      });
    });
    return panel;
  }

  /* ---------------- 通用浮层骨架（支持返回键与底部安全区） ---------------- */
  function openOverlay(title, subtitle) {
    closeOverlay();
    try {
      if (window.Android && typeof window.Android.setChromeHidden === "function") {
        window.Android.setChromeHidden(true);
      }
    } catch (e) { }
    overlayRoot = document.createElement("div");
    overlayRoot.className = "ext36-root";
    overlayRoot.style.cssText = "position:fixed;inset:0;background:linear-gradient(168deg,#e6f4f7,#f4f9fc 48%,#dff1ee);z-index:9999;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:calc(16px + env(safe-area-inset-top,0px)) 14px calc(120px + env(safe-area-inset-bottom, 0px))";
    overlayRoot.innerHTML =
      "<div style='display:flex;align-items:center;justify-content:space-between;gap:8px'>" +
      "<strong style='font-size:17px'>" + escapeHtml(title) + "</strong>" +
      "<button class='ext36-btn' id='ext36Close' style='width:auto;min-height:42px;padding:6px 14px'>返回</button></div>" +
      "<div class='ext36-dim' style='margin:6px 0 10px'>" + escapeHtml(subtitle || "") + "</div>" +
      "<div id='ext36PanelBody'><div class='ext36-state' id='ext36Loading'>加载中…</div></div>";
    overlayRoot.querySelector("#ext36Close").addEventListener("click", closeOverlay);
    document.body.appendChild(overlayRoot);
    return overlayRoot.querySelector("#ext36PanelBody");
  }

  function closeOverlay() {
    if (overlayRoot) {
      overlayRoot.remove();
      overlayRoot = null;
    }
    if (guardianSession) { guardianSession.dispose(); guardianSession = null; }
    var v3Open = window.LuminaV3UI && window.LuminaV3UI.getState && window.LuminaV3UI.getState().open;
    if (!v3Open) {
      try {
        if (window.Android && typeof window.Android.setChromeHidden === "function") {
          window.Android.setChromeHidden(false);
        }
      } catch (e) { }
    }
    ensureHomeCards();
  }

  function showState(body, kind, message, retryFn) {
    var html = "<div class='ext36-state " + (kind === "failed" ? "error" : "") + "'>" + escapeHtml(message || "");
    if (retryFn) html += "<br><button class='ext36-btn' id='ext36Retry'>重试</button>";
    html += "</div>";
    body.innerHTML = html;
    if (retryFn) body.querySelector("#ext36Retry").addEventListener("click", retryFn);
  }

  /* ---------------- 统一入口分发 ---------------- */
  function openEntry(key) {
    if (key === "v37_plan") {
      if (window.LuminaV3UI) window.LuminaV3UI.open("input");
      return;
    }
    if (key === "v37_continue") {
      var snap = currentFinalSnapshot();
      if (!snap || !snap.route) {
        var b0 = openOverlay("继续行程", "当前还没有进行中的正式行程。");
        b0.innerHTML = "<div class='ext36-panel'><div class='ext36-dim' style='margin-bottom:10px'>你还没有确认任何行程，可以先规划一次新出行，或从历史行程中恢复。</div>" +
          "<button class='ext36-btn primary' id='ext37GoPlan' style='width:auto;margin-right:8px'>规划一次出行</button>" +
          "<button class='ext36-btn' id='ext37GoHist' style='width:auto'>查看历史行程</button></div>";
        b0.querySelector("#ext37GoPlan").addEventListener("click", function () { closeOverlay(); openEntry("v37_plan"); });
        b0.querySelector("#ext37GoHist").addEventListener("click", function () { openEntry("v37_history"); });
        return;
      }
      if (window.LuminaV3UI) window.LuminaV3UI.continueTrip();
      return;
    }
    if (key === "v37_ledger") {
      if (window.LuminaV3UI && typeof window.LuminaV3UI.openLedger === "function") {
        window.LuminaV3UI.openLedger();
      }
      return;
    }
    if (key === "v37_history") {
      renderHistoryRecapPanel();
      return;
    }
    if (key === "v32_rooms_create") {
      renderRoomsPanel("create");
      return;
    }
    if (key === "v32_rooms_join") {
      renderRoomsPanel("join");
      return;
    }
    var entry = ENTRIES.find(function (e) { return e.key === key; });
    if (!entry) return;
    if (!isFormalEntryEnabled(entry.flag)) {
      var b = openOverlay(entry.title, entry.desc);
      showState(b, "empty", "该模块已在开发者开关中被手动关闭。");
      return;
    }
    if (key === "v31_import") renderImportPanel();
    else if (key === "v32_rooms") renderRoomsPanel("create");
    else if (key === "v33_matrix") renderMatrixPanel();
    else if (key === "v34_guardian") renderGuardianPanel();
    else if (key === "v35_memory") renderMemoryPanel();
    else if (key === "v36_companion") renderCompanionPanel();
  }

  /* ---------------- 2. 多模态输入（OCR / 语音 / 粘贴 / 行编辑合并拆分 / 脱敏预览） ---------------- */
  function renderImportPanel() {
    var body = openOverlay("截图 OCR / 语音 / 文字导入", "端侧中文 OCR 原图绝不上传；识别后可逐行改字、拆分合并、指派成员并预览实际脱敏文本。");
    var cap = NS.v31capture.createCapture();
    var caps = cap.getCapabilities();
    var session = NS.v31import.createImportSession();
    var html = "<div class='ext36-panel'>" +
      "<h3>1. 获取聊天或口述需求</h3>" +
      "<div style='display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px'>" +
      (caps.ocr
        ? "<button class='ext36-btn primary' id='ext36ImportOcr' style='width:auto'>📷 选择截图（中文 OCR）</button>" +
          "<button class='ext36-btn' id='ext36ImportOcrCancel' style='width:auto'>取消识别</button>"
        : "<span class='ext36-tag dim'>当前环境无原生 OCR 桥，请直接粘贴文字</span>") +
      (caps.speech
        ? "<button class='ext36-btn' id='ext36ImportSpeak' style='width:auto'>🎙️ 语音补充</button>" +
          "<button class='ext36-btn' id='ext36ImportSpeakCancel' style='width:auto'>停止语音</button>"
        : "") +
      "</div>" +
      "<div class='ext36-dim' id='ext36OcrState'>端侧中文识别，原图不上传服务器；空识别不会用样例替代。</div>" +
      "<div class='ext36-dim' id='ext36SpeakState'></div>" +
      "<textarea class='ext36-textarea' id='ext36ImportText' style='margin-top:8px' placeholder='可直接粘贴聊天记录，或由上方截图 OCR / 语音自动填入（每行一条）：&#10;A：我想拍江景&#10;B：我们仨最多花230元&#10;C：我下午四点要走，别爬山'></textarea>" +
      "<div style='margin-top:8px;display:flex;gap:8px;flex-wrap:wrap'>" +
      "<button class='ext36-btn primary' id='ext36ImportParse' style='flex:1'>解析为逐条核对 →</button>" +
      "<button class='ext36-btn' id='ext36ImportClear' style='width:auto'>清空</button>" +
      "</div></div>" +
      "<div class='ext36-panel' id='ext36ImportReview' style='display:none'></div>";
    body.innerHTML = html;

    var speakToken = null;
    var ocrToken = null;
    var stateEl = body.querySelector("#ext36SpeakState");
    var ocrStateEl = body.querySelector("#ext36OcrState");
    var ta = body.querySelector("#ext36ImportText");

    function onNativeEvent(ev) {
      var d = ev && ev.detail;
      if (!d) return;
      if (ocrToken && d.token === ocrToken) {
        if (d.kind === "pick" && d.ok) {
          ocrStateEl.textContent = "已选图，正在端侧识别中文文字…";
          cap.recognizeText(ocrToken);
        } else if (d.kind === "ocr_done") {
          var textOut = d.text || (Array.isArray(d.lines) ? d.lines.join("\n") : "");
          if (textOut) {
            ta.value = (ta.value ? ta.value.replace(/\n$/, "") + "\n" : "") + textOut;
            ocrStateEl.textContent = "端侧中文 OCR 完成（共 " + (Array.isArray(d.lines) ? d.lines.length : textOut.split("\n").length) + " 行），请核对并解析。";
          } else {
            ocrStateEl.textContent = "未在图片中识别到有效文字（不会自动替换样例），可重选截图或手填。";
          }
          ocrToken = null;
        } else if (d.error) {
          ocrStateEl.textContent = "图片识别失败：" + d.error + "（可重选截图或改用手动粘贴）";
          ocrToken = null;
        }
        return;
      }
      if (speakToken && d.token === speakToken) {
        if (d.kind === "speech_partial") {
          stateEl.textContent = "正在听写：" + (d.text || "");
        } else if (d.kind === "speech_final") {
          if (d.text) ta.value = (ta.value ? ta.value.replace(/\n$/, "") + "\n" : "") + d.text;
          stateEl.textContent = "语音已追加到文本框，可继续修改或点击「解析为逐条核对」。";
          speakToken = null;
        } else if (d.error) {
          stateEl.textContent = "语音识别失败：" + d.error + "（可重试或改用文字输入）";
          speakToken = null;
        }
      }
    }
    if (caps.ocr || caps.speech) window.addEventListener("lumina36-native", onNativeEvent);
    if (caps.ocr) {
      body.querySelector("#ext36ImportOcr").addEventListener("click", function () {
        var r = cap.pickImage();
        if (!r.ok) { ocrStateEl.textContent = r.error.safeMessage; return; }
        ocrToken = r.token;
        ocrStateEl.textContent = "请在系统选择器中选取 1 张聊天截图…";
      });
      body.querySelector("#ext36ImportOcrCancel").addEventListener("click", function () {
        if (ocrToken && window.QYLumina36Native && typeof window.QYLumina36Native.cancelOcr === "function") {
          try { window.QYLumina36Native.cancelOcr(ocrToken); } catch (e) { }
        }
        ocrToken = null;
        ocrStateEl.textContent = "已取消识别";
      });
    }
    if (caps.speech) {
      body.querySelector("#ext36ImportSpeak").addEventListener("click", function () {
        var r = cap.startSpeech();
        if (!r.ok) { stateEl.textContent = r.error.safeMessage; return; }
        speakToken = r.token;
        stateEl.textContent = "请说话（系统语音可能联网处理音频）…";
      });
      body.querySelector("#ext36ImportSpeakCancel").addEventListener("click", function () {
        cap.cancelSpeech();
        speakToken = null;
        stateEl.textContent = "已停止语音";
      });
    }
    body.querySelector("#ext36ImportClear").addEventListener("click", function () { ta.value = ""; });
    body.querySelector("#ext36ImportParse").addEventListener("click", function () {
      var raw = ta.value || "";
      var rawLines = raw.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (!rawLines.length) { showState(body.querySelector("#ext36ImportReview"), "failed", "文本框为空，请先选图 OCR、语音或粘贴文字"); return; }
      session = NS.v31import.createImportSession();
      rawLines.forEach(function (l) {
        var m = l.match(/^([A-D甲乙丙丁])[:：\s]+(.+)$/);
        var spkMap = { "甲": "A", "乙": "B", "丙": "C", "丁": "D" };
        var content = m ? m[2].trim() : l;
        var red = NS.v31redact && NS.v31redact.redactText ? NS.v31redact.redactText(content).text : content;
        var added = session.addManualLine(red);
        if (added.ok && m) {
          session.assignSpeaker(added.sourceLineId, spkMap[m[1]] || m[1]);
        }
      });
      renderImportReview(body.querySelector("#ext36ImportReview"), session, cap);
    });
  }

  function renderImportReview(container, session, cap) {
    container.style.display = "";
    var cluster = session.cluster();
    var lines = session.getLines();
    var html = "<h3>2. 逐条核对（可改字 / 拆分 / 合并 / 指派成员 / 删除）</h3><ul class='ext36-list'>";
    lines.forEach(function (l, idx) {
      var assigned = cluster.assignments && cluster.assignments[l.sourceLineId] ? cluster.assignments[l.sourceLineId] : null;
      html += "<li><input class='ext36-input ext36-line-edit' data-lid='" + l.sourceLineId + "' value='" + escapeHtml(l.text) + "' style='min-height:42px;margin-bottom:6px'>" +
        "<div style='display:flex;flex-wrap:wrap;gap:4px;align-items:center'>" +
        ["A", "B", "C", "D"].map(function (m) {
          var active = assigned === m ? " primary" : "";
          return "<button class='ext36-btn ext36-spk" + active + "' data-lid='" + l.sourceLineId + "' data-spk='" + m + "' style='width:auto;min-height:38px;padding:2px 10px'>" + m + "</button>";
        }).join("") +
        (idx > 0 ? "<button class='ext36-btn ext36-merge' data-idx='" + idx + "' style='width:auto;min-height:38px;padding:2px 8px;font-size:12px'>合并到上行</button>" : "") +
        "<button class='ext36-btn ext36-del warn' data-lid='" + l.sourceLineId + "' style='width:auto;min-height:38px;padding:2px 8px;font-size:12px'>删除</button>" +
        "</div></li>";
    });
    html += "</ul><div class='ext36-dim' style='margin:6px 0'>当前成员数：" + cluster.memberCount + "（限 2–4 人）；未指派行数：" + cluster.unknownSpeakerClusters + "</div>";
    // 展示即将提交的实际脱敏文本预览
    var preview = session.buildConfirmedInput({ scope: "interpret_text_only", confirmed: true });
    if (preview.ok) {
      html += "<div style='padding:8px 10px;border-radius:10px;background:#f0fdfa;border:1px solid #99f6e4;font-size:12.5px;margin:8px 0'><strong>即将提交的脱敏文本预览：</strong>" +
        preview.input.members.map(function (m) { return "<div><b>" + escapeHtml(m.memberId) + "</b>：" + escapeHtml(m.text) + "</div>"; }).join("") + "</div>";
    }
    html += "<div style='margin-top:10px'><button class='ext36-btn primary' id='ext36ImportConfirm' style='width:100%'>确认并进入「只问一句」规划 →</button></div>";
    container.innerHTML = html;

    container.querySelectorAll(".ext36-line-edit").forEach(function (inp) {
      inp.addEventListener("change", function () {
        if (typeof session.updateLineText === "function") {
          session.updateLineText(inp.getAttribute("data-lid"), inp.value.trim() || inp.value);
          renderImportReview(container, session, cap);
        }
      });
    });
    container.querySelectorAll(".ext36-spk").forEach(function (btn) {
      btn.addEventListener("click", function () {
        session.assignSpeaker(btn.getAttribute("data-lid"), btn.getAttribute("data-spk"));
        renderImportReview(container, session, cap);
      });
    });
    container.querySelectorAll(".ext36-merge").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var i = Number(btn.getAttribute("data-idx"));
        var curLines = session.getLines();
        if (i > 0 && curLines[i] && curLines[i - 1] && typeof session.updateLineText === "function") {
          session.updateLineText(curLines[i - 1].sourceLineId, curLines[i - 1].text + "，" + curLines[i].text);
          session.removeLine(curLines[i].sourceLineId);
          renderImportReview(container, session, cap);
        }
      });
    });
    container.querySelectorAll(".ext36-del").forEach(function (btn) {
      btn.addEventListener("click", function () {
        session.removeLine(btn.getAttribute("data-lid"));
        renderImportReview(container, session, cap);
      });
    });
    container.querySelector("#ext36ImportConfirm").addEventListener("click", function () {
      var review = NS.v31review.createReviewSession(session);
      var res = review.confirm({ scope: "interpret_text_only", confirmed: true });
      if (!res.ok) {
        alert(res.error.safeMessage);
        return;
      }
      var sub = host.submitInput(res.input.members.map(function (m) {
        return { id: m.memberId, text: m.text };
      }));
      if (!sub.ok) { alert(sub.error.safeMessage); return; }
      session.finish();
      closeOverlay();
      if (window.LuminaV3UI) {
        window.LuminaV3UI.open("input");
        window.LuminaV3UI.runParse();
      }
    });
  }

  /* ---------------- 3. 多人同行房间（建房/加入/脱敏共享/汇总只问一句/定向追问/自动收题回答/发布同步） ---------------- */
  function createRealRoomClient() {
    var acct = accountKey() || "guest";
    return NS.v32client.createRoomClient({
      transport: {
        request: function (method, path, payload, headers) {
          if (typeof fetch !== "function") return Promise.resolve({ status: 0, json: null });
          return fetch(path, {
            method: method,
            headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
            body: payload ? JSON.stringify(payload) : undefined
          }).then(function (resp) {
            return resp.json().catch(function () { return null; }).then(function (j) { return { status: resp.status, json: j }; });
          }).catch(function () { return { status: 0, json: null }; });
        },
        fetchFn: typeof fetch === "function" ? fetch : null
      },
      auth: { getToken: function () { return sharedToken() || null; } },
      storage: window.localStorage,
      accountKey: acct,
      tripId: (currentFinalSnapshot() || {}).tripId || "trip_default"
    });
  }

  function renderRoomsPanel(initialMode) {
    var title = initialMode === "join" ? "加入同行房间" : "多人同行房间";
    var body = openOverlay(title, "HTTP 前台增量同步；每人先在本机解析并主动勾选允许共享的脱敏条件，主持人汇总后通过「只问一句」定向追问并同步路线。");
    var client = roomState.client || createRealRoomClient();
    roomState.client = client;

    var localParsedPreview = null; // 本机预解析出的结构化字段与选中状态
    var statusNotice = "";
    var statusIsErr = false;

    function buildRoomSolverFromSnapshot(snap) {
      var E = window.LuminaV3Engine;
      var tripCtx = currentTripContext();
      if (!E || !tripCtx) return { ok: false, reason: "缺少本地候选地点上下文" };
      var membersList = [];
      var allFacts = [];
      var allQuestions = [];
      var activeMembers = Array.isArray(snap.members) ? snap.members : [];
      activeMembers.forEach(function (m) {
        var mid = String(m.memberId);
        var text = (m.publicInput && m.publicInput.text)
          || (m.myInput && m.myInput.visibility === "public" ? m.myInput.text : "");
        membersList.push({ id: mid, name: mid, text: text });
        if (m.publicInput && Array.isArray(m.publicInput.sharedFacts) && m.publicInput.sharedFacts.length) {
          m.publicInput.sharedFacts.forEach(function (f) { allFacts.push(Object.assign({}, f, { member: mid })); });
          (m.publicInput.sharedQuestions || []).forEach(function (q) { allQuestions.push(Object.assign({}, q, { member: mid })); });
        } else if (text) {
          var p = E.parseMemberUtterancesLocal([{ member: mid, text: text }], { timePeriod: "下午" });
          (p.facts || []).forEach(function (f) { allFacts.push(f); });
          (p.questions || []).forEach(function (q) { allQuestions.push(q); });
        }
      });
      var mbMap = {};
      membersList.forEach(function (m) {
        mbMap[m.id] = { id: m.id, name: m.name, budgetFen: null, spentFen: 0, hardExcl: [], softExcl: [], prefs: [], returnByMin: null, departLastByMin: null, softLowWalk: false };
      });
      var groupCap = Infinity;
      allFacts.forEach(function (f) {
        if (f.field === "budgetTotalFen" && typeof f.value === "number") {
          groupCap = Math.min(groupCap, f.value);
          return;
        }
        var mb = mbMap[f.member];
        if (!mb) return;
        if (f.field === "excludedTag" && mb.hardExcl.indexOf(f.value) < 0) mb.hardExcl.push(f.value);
        else if (f.field === "softExcludedTag" && mb.softExcl.indexOf(f.value) < 0) mb.softExcl.push(f.value);
        else if (f.field === "preferTag" && mb.prefs.indexOf(f.value) < 0) mb.prefs.push(f.value);
        else if (f.field === "returnByMin") mb.returnByMin = mb.returnByMin == null ? f.value : Math.min(mb.returnByMin, f.value);
        else if (f.field === "departLastByMin") mb.departLastByMin = mb.departLastByMin == null ? f.value : Math.min(mb.departLastByMin, f.value);
        else if (f.field === "budgetPerPersonFen") mb.budgetFen = mb.budgetFen == null ? f.value : Math.min(mb.budgetFen, f.value);
      });
      var ctx = {
        spotsById: tripCtx.spotsById,
        edges: tripCtx.edges,
        meetingSpotId: tripCtx.meetingSpotId,
        candidateSpotIds: tripCtx.candidateSpotIds,
        startMin: tripCtx.startMin,
        returnBufferMin: tripCtx.returnBufferMin || 5,
        groupBudgetTotalFen: groupCap,
        members: Object.keys(mbMap).map(function (k) { return mbMap[k]; })
      };
      // 叠加房间内已回答问题的真实答案
      var answeredQids = {};
      (snap.questions || []).forEach(function (q) {
        if (q.status === "answered" && q.answer && q.answer.field && q.answer.value != null) {
          answeredQids[q.id] = true;
          ctx = E.applyOptionToCtx(ctx, q.answer.memberId, { field: q.answer.field, value: q.answer.value });
        }
      });
      var remainingQs = allQuestions.filter(function (q) { return !answeredQids[q.id]; });
      var dec = E.rankClarificationQuestions(ctx, remainingQs, { minStops: 2, maxStops: 3 });
      return { ok: true, ctx: ctx, decision: dec, remainingQuestions: remainingQs };
    }

    function render() {
      var st = client.getState();
      var snap = st.snapshot;
      var hasToken = Boolean(sharedToken()) || (window.LuminaV3UI && window.LuminaV3UI.hasSharedAuthToken && window.LuminaV3UI.hasSharedAuthToken());
      var outbox = typeof client.getOutboxItems === "function" ? client.getOutboxItems() : [];

      var html = "";
      if (!hasToken) {
        html += "<div class='ext36-panel'><div class='ext36-state error'>未检测到社区登录态：请先回首页左上角登录，登录后返回本页即可建房或加入房间。</div></div>";
      }
      if (statusNotice) {
        html += "<div class='ext36-panel'><div class='ext36-state " + (statusIsErr ? "error" : "") + "'>" + statusNotice + "</div></div>";
      }

      // 建房 / 加入面板
      html += "<div class='ext36-panel'><h3>1. " + (st.roomId ? ("当前房间 · 版本 r" + st.revision) : "创建或加入房间") + "</h3>";
      if (!st.roomId) {
        html += "<div style='display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px'>" +
          (initialMode !== "join" ? "<button class='ext36-btn primary' id='ext36RoomCreate' style='flex:1'>创建同行房间</button>" : "") +
          "</div>" +
          "<div style='display:flex;gap:8px;align-items:center'>" +
          "<input class='ext36-input' id='ext36RoomCode' placeholder='输入 8 位邀请码' style='flex:1'>" +
          "<button class='ext36-btn primary' id='ext36RoomJoin' style='width:auto'>加入房间</button>" +
          "</div>" +
          (initialMode === "join" ? "<div style='margin-top:8px'><button class='ext36-btn' id='ext36RoomCreate' style='width:100%'>或者我来创建新房间</button></div>" : "");
      } else {
        html += "<div class='ext36-dim'>我的身份：<b>" + (st.role === "host" ? "主持人" : "成员") + " " + escapeHtml(st.memberId || "") + "</b>" +
          (roomState.inviteCode ? (" · 邀请码：<b>" + escapeHtml(roomState.inviteCode) + "</b> <button class='ext36-btn' id='ext36CopyInvite' style='min-height:36px;padding:2px 10px;font-size:12px'>一键复制</button>") : "") +
          "</div>";
        if (snap && Array.isArray(snap.members)) {
          html += "<ul class='ext36-list' style='margin-top:6px'>";
          snap.members.forEach(function (m) {
            var stateBadge = m.hasInput
              ? (m.inputVisibility === "public" ? "<span class='ext36-tag'>已共享脱敏条件</span>" : "<span class='ext36-tag warn'>仅本机私密（未参与房主汇总）</span>")
              : "<span class='ext36-tag dim'>等待提交</span>";
            html += "<li><b>" + (m.role === "host" ? "主持人 " : "成员 ") + escapeHtml(m.memberId) + "</b> " + stateBadge + "</li>";
          });
          html += "</ul>";
        }
        if (snap && Array.isArray(snap.privateBlockedMembers) && snap.privateBlockedMembers.length) {
          html += "<div class='ext36-state error' style='text-align:left;padding:8px'>⚠️ 成员 " + escapeHtml(snap.privateBlockedMembers.join("、")) + " 当前选择了私密提交且服务端私密求解未开启，其限制不会自动参与房主规划，请改为「共享已选脱敏条件」或单机规划。</div>";
        }
        html += "<div style='display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'>" +
          "<button class='ext36-btn' id='ext36RoomRefresh' style='width:auto'>刷新进度</button>" +
          (outbox.length ? "<button class='ext36-btn warn' id='ext36RoomFlush' style='width:auto'>补发待同步（" + outbox.length + "）</button>" : "") +
          "<button class='ext36-btn warn' id='ext36RoomLeave' style='width:auto'>离开房间</button>" +
          "</div>";
      }
      html += "</div>";

      // 若已加入：个人输入 + 本机预解析勾选共享
      if (st.roomId) {
        html += "<div class='ext36-panel'><h3>2. 我的需求（先在本机解析，自主选择是否共享）</h3>" +
          "<textarea class='ext36-textarea' id='ext36RoomInput' placeholder='输入你的想法，如：我想喝咖啡，我下午四点要走'>" + escapeHtml((localParsedPreview && localParsedPreview.rawText) || (client.loadDraft() && client.loadDraft().text) || "") + "</textarea>" +
          "<div style='display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'>" +
          "<button class='ext36-btn' id='ext36RoomPreviewLocal' style='flex:1'>本机先解析并选择共享字段</button>" +
          "<button class='ext36-btn' id='ext36RoomDraft' style='width:auto'>存本机草稿</button>" +
          "</div>";
        if (localParsedPreview) {
          html += "<div style='margin-top:8px;padding:10px;border-radius:10px;background:#f0fdfa;border:1px solid #99f6e4;font-size:12.5px'>" +
            "<strong>勾选允许共享给房主参与规划的脱敏条件：</strong>";
          if (!localParsedPreview.facts.length && !localParsedPreview.questions.length) {
            html += "<div class='ext36-dim'>已保留你的脱敏文本，可直接确认共享或仅保留本机。</div>";
          }
          localParsedPreview.facts.forEach(function (f, i) {
            html += "<label style='display:flex;align-items:center;gap:6px;margin:4px 0'><input type='checkbox' class='ext36-rm-fact-cb' data-i='" + i + "'" + (f._checked ? " checked" : "") + "> <span>" + escapeHtml(f.evidence || f.field) + "</span></label>";
          });
          localParsedPreview.questions.forEach(function (q) {
            html += "<div class='ext36-dim'>• 待确认歧义：「" + escapeHtml(q.evidence) + "」（若影响路线将定向发给你本人确认）</div>";
          });
          html += "<div style='display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'>" +
            "<button class='ext36-btn primary' id='ext36RoomSubmitPublic' style='flex:1'>共享已选脱敏条件参与规划</button>" +
            "<button class='ext36-btn' id='ext36RoomSubmitPrivate' style='width:auto'>仅保留本机（私密）</button>" +
            "</div></div>";
        } else {
          html += "<div style='display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'>" +
            "<button class='ext36-btn primary' id='ext36RoomSubmitPublic' style='flex:1'>共享脱敏条件参与规划</button>" +
            "<button class='ext36-btn' id='ext36RoomSubmitPrivate' style='width:auto'>仅保留本机</button>" +
            "</div>";
        }
        html += "</div>";

        // 定向追问卡片（目标成员自动看到并可直接调用 submitAnswer！）
        var openMine = (snap && Array.isArray(snap.questions))
          ? snap.questions.filter(function (q) { return q.status === "open" && q.targetMemberId === st.memberId && Array.isArray(q.options); })[0]
          : null;
        if (openMine) {
          html += "<div class='ext36-panel' style='border:2px solid #0f766e;background:#f0fdfa'><h3>3. 🙋 请你确认一个关键问题</h3>" +
            "<div style='font-size:14px;font-weight:700;margin-bottom:8px'>" + escapeHtml(openMine.prompt) + "</div>";
          openMine.options.forEach(function (o) {
            html += "<button class='ext36-btn primary ext36-rm-answer-opt' data-qid='" + escapeHtml(openMine.id) + "' data-oid='" + escapeHtml(o.optionId) + "' style='width:100%;margin-bottom:6px'>" + escapeHtml(o.label) + "</button>";
          });
          html += "<div style='display:flex;gap:6px;margin-top:4px'><input class='ext36-input' id='ext36RmSelfAns' placeholder='或自填说明'><button class='ext36-btn' id='ext36RmSelfAnsBtn' data-qid='" + escapeHtml(openMine.id) + "' style='width:auto'>提交自填</button></div></div>";
        }

        // 主持人汇总与规划控制区（直接调用真实 rankClarificationQuestions + registerQuestion + publishOrQueue！）
        if (st.role === "host") {
          html += "<div class='ext36-panel'><h3>3. 主持人汇总与「只问一句」决策</h3>" +
            "<button class='ext36-btn primary' id='ext36RoomAggregate' style='width:100%;margin-bottom:8px'>汇总已共享条件并运行「只问一句」</button>";
          if (roomState.hostDecision) {
            var hd = roomState.hostDecision;
            if (hd.shouldAsk && hd.topQuestion) {
              html += "<div class='ext36-dim' style='margin-bottom:8px'>算法选出最关键问题（对象：<b>成员 " + escapeHtml(hd.topQuestion.member) + "</b>）：" + escapeHtml(hd.topQuestion.prompt) + "<br>原因：" + escapeHtml(hd.topQuestion.explanation) + "</div>" +
                "<button class='ext36-btn primary' id='ext36RoomSendQuestion' style='width:100%'>定向发送给成员 " + escapeHtml(hd.topQuestion.member) + " 确认</button>";
            } else if (roomState.hostRoutePreview) {
              var rp = roomState.hostRoutePreview;
              html += "<div style='padding:8px 10px;border-radius:10px;background:#dcfce7;font-size:13px;margin-bottom:8px'>" +
                "<strong>已算出共同可行路线：</strong>" + escapeHtml(rp.timeline.map(function (s) { return s.name; }).join(" → ")) +
                "<br>预计返回：" + fmtMin(rp.returnMin) + "</div>" +
                "<button class='ext36-btn primary' id='ext36RoomPublishFinal' style='width:100%'>确认并发布到全员房间 →</button>";
            } else {
              html += "<div class='ext36-state error'>当前条件下暂无共同可行路线，请与成员确认放宽某项条件后重试。</div>";
            }
          }
          html += "</div>";
        }

        // 已发布权威路线同步区（成员可直接同步到本机与地图，同时保持各自私人账本独立）
        if (snap && snap.publishedProposal && Array.isArray(snap.publishedProposal.routeSpotIds) && snap.publishedProposal.routeSpotIds.length) {
          var pub = snap.publishedProposal;
          html += "<div class='ext36-panel' style='border-color:#0284c7'><h3>4. 房间已发布正式路线（r" + escapeHtml(String(pub.roomRevision || st.revision)) + "）</h3>" +
            "<div class='ext36-dim'>站序：" + escapeHtml((pub.timeline && pub.timeline.length ? pub.timeline.map(function (s) { return s.name; }) : pub.routeSpotIds).join(" → ")) +
            "<br>预计返回：" + fmtMin(pub.expectedReturnMin) + " · " + escapeHtml(pub.reason || "") + "</div>" +
            "<div style='display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'>" +
            "<button class='ext36-btn primary' id='ext36RoomApplyLocal' style='flex:1'>同步到本机行程（保留私账）</button>" +
            "<button class='ext36-btn' id='ext36RoomOpenMap' style='width:auto'>在地图查看</button>" +
            "</div></div>";
        }
      }

      body.innerHTML = html;

      // 绑定房间交互事件
      var createBtn = body.querySelector("#ext36RoomCreate");
      if (createBtn) createBtn.addEventListener("click", function () {
        if (!hasToken) { statusNotice = "请先回首页登录社区账号再建房"; statusIsErr = true; render(); return; }
        client.createRoom({ capacity: 4 }).then(function (r) {
          if (!r.ok) { statusNotice = escapeHtml(r.error.safeMessage); statusIsErr = true; render(); return; }
          roomState.inviteCode = r.inviteCode;
          statusNotice = "房间已创建！邀请码：<b>" + escapeHtml(r.inviteCode) + "</b>（发给同伴即可加入）";
          statusIsErr = false;
          startRoomSync();
          client.refreshSnapshot().then(render);
        });
      });

      var joinBtn = body.querySelector("#ext36RoomJoin");
      if (joinBtn) joinBtn.addEventListener("click", function () {
        if (!hasToken) { statusNotice = "请先回首页登录社区账号再加入"; statusIsErr = true; render(); return; }
        var code = (body.querySelector("#ext36RoomCode").value || "").trim().toUpperCase();
        client.joinRoom(code).then(function (r) {
          if (!r.ok) { statusNotice = escapeHtml(r.error.safeMessage); statusIsErr = true; render(); return; }
          statusNotice = "已加入房间（成员 " + escapeHtml(r.memberId) + "）";
          statusIsErr = false;
          startRoomSync();
          client.refreshSnapshot().then(render);
        });
      });

      var copyBtn = body.querySelector("#ext36CopyInvite");
      if (copyBtn) copyBtn.addEventListener("click", function () {
        if (navigator.clipboard && roomState.inviteCode) navigator.clipboard.writeText(roomState.inviteCode).catch(function () { });
        statusNotice = "已复制邀请码：" + escapeHtml(roomState.inviteCode || "");
        statusIsErr = false;
        render();
      });

      var refBtn = body.querySelector("#ext36RoomRefresh");
      if (refBtn) refBtn.addEventListener("click", function () { client.refreshSnapshot().then(render); });
      var flushBtn = body.querySelector("#ext36RoomFlush");
      if (flushBtn) flushBtn.addEventListener("click", function () {
        client.flushOutbox().then(function (fr) {
          statusNotice = fr.ok ? "待同步队列已补发完成" : "仍有待同步项或存在版本冲突，请刷新核对";
          statusIsErr = !fr.ok;
          client.refreshSnapshot().then(render);
        });
      });
      var leaveBtn = body.querySelector("#ext36RoomLeave");
      if (leaveBtn) leaveBtn.addEventListener("click", function () {
        client.leave().then(function () {
          roomState.client = null;
          roomState.inviteCode = null;
          roomState.hostDecision = null;
          roomState.hostRoutePreview = null;
          statusNotice = "已离开房间";
          statusIsErr = false;
          render();
        });
      });

      var prevLocalBtn = body.querySelector("#ext36RoomPreviewLocal");
      if (prevLocalBtn) prevLocalBtn.addEventListener("click", function () {
        var rawTxt = (body.querySelector("#ext36RoomInput").value || "").trim();
        if (!rawTxt) { statusNotice = "请先输入你的需求"; statusIsErr = true; render(); return; }
        var p = window.LuminaV3Engine.parseMemberUtterancesLocal([{ member: st.memberId || "A", text: rawTxt }], { timePeriod: "下午" });
        localParsedPreview = {
          rawText: rawTxt,
          facts: (p.facts || []).map(function (f) { return Object.assign({}, f, { _checked: true }); }),
          questions: p.questions || []
        };
        render();
      });

      body.querySelectorAll(".ext36-rm-fact-cb").forEach(function (cb) {
        cb.addEventListener("change", function () {
          var i = Number(cb.getAttribute("data-i"));
          if (localParsedPreview && localParsedPreview.facts[i]) localParsedPreview.facts[i]._checked = cb.checked;
        });
      });

      var draftBtn = body.querySelector("#ext36RoomDraft");
      if (draftBtn) draftBtn.addEventListener("click", function () {
        var r = client.saveDraft(body.querySelector("#ext36RoomInput").value);
        statusNotice = r.ok ? "草稿已存本机" : "草稿保存失败";
        statusIsErr = !r.ok;
        render();
      });

      function doSubmitInput(visibility) {
        var txt = (body.querySelector("#ext36RoomInput").value || "").trim();
        if (!txt) { statusNotice = "请输入需求后再提交"; statusIsErr = true; render(); return; }
        var payload = { text: txt, confirmed: true, visibility: visibility };
        if (visibility === "public" && localParsedPreview) {
          payload.sharedFacts = localParsedPreview.facts.filter(function (f) { return f._checked; });
          payload.sharedQuestions = localParsedPreview.questions;
        }
        client.refreshSnapshot().then(function () {
          return client.submitInput(payload);
        }).then(function (r) {
          if (!r.ok) { statusNotice = escapeHtml(r.error.safeMessage); statusIsErr = true; render(); return; }
          statusNotice = visibility === "public" ? "已共享脱敏条件（r" + r.revision + "）" : "已仅在本机/私密保存（r" + r.revision + "）";
          statusIsErr = false;
          client.refreshSnapshot().then(render);
        });
      }
      var subPub = body.querySelector("#ext36RoomSubmitPublic");
      if (subPub) subPub.addEventListener("click", function () { doSubmitInput("public"); });
      var subPriv = body.querySelector("#ext36RoomSubmitPrivate");
      if (subPriv) subPriv.addEventListener("click", function () { doSubmitInput("private"); });

      // 目标成员点击回答定向追问（直接调 client.submitAnswer！）
      body.querySelectorAll(".ext36-rm-answer-opt").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var qid = btn.getAttribute("data-qid");
          var oid = btn.getAttribute("data-oid");
          client.submitAnswer(qid, oid).then(function (r) {
            statusNotice = r.ok ? "你的确认已提交给主持人（r" + r.revision + "），正在等待路线更新" : escapeHtml(r.error.safeMessage);
            statusIsErr = !r.ok;
            client.refreshSnapshot().then(render);
          });
        });
      });
      var selfAnsBtn = body.querySelector("#ext36RmSelfAnsBtn");
      if (selfAnsBtn) selfAnsBtn.addEventListener("click", function () {
        var qid = selfAnsBtn.getAttribute("data-qid");
        var txt = (body.querySelector("#ext36RmSelfAns").value || "").trim();
        if (!txt) return;
        client.submitAnswer(qid, null, txt).then(function (r) {
          statusNotice = r.ok ? "自填回答已提交（r" + r.revision + "）" : escapeHtml(r.error.safeMessage);
          statusIsErr = !r.ok;
          client.refreshSnapshot().then(render);
        });
      });

      // 主持人汇总与定向追问 / 发布
      var aggBtn = body.querySelector("#ext36RoomAggregate");
      if (aggBtn) aggBtn.addEventListener("click", function () {
        client.refreshSnapshot().then(function (sRes) {
          if (!sRes.ok) { statusNotice = escapeHtml(sRes.error.safeMessage); statusIsErr = true; render(); return; }
          var solved = buildRoomSolverFromSnapshot(sRes.snapshot);
          if (!solved.ok) { statusNotice = escapeHtml(solved.reason); statusIsErr = true; render(); return; }
          roomState.hostBaseCtx = solved.ctx;
          roomState.hostDecision = solved.decision;
          roomState.hostRoutePreview = solved.decision.commonBestRoute || null;
          statusNotice = solved.decision.shouldAsk ? "已定位最关键分歧问题，请点击下方定向发送给对应成员" : "所有成员条件已汇聚，无需再打断追问，可直接发布路线";
          statusIsErr = false;
          render();
        });
      });

      var sendQBtn = body.querySelector("#ext36RoomSendQuestion");
      if (sendQBtn) sendQBtn.addEventListener("click", function () {
        var q = roomState.hostDecision && roomState.hostDecision.topQuestion;
        if (!q) return;
        client.registerQuestion({
          id: q.id,
          targetMemberId: q.member,
          prompt: q.prompt,
          options: q.options.map(function (o, i) { return { optionId: "opt_" + i, label: o.label, field: o.field, value: o.value }; })
        }).then(function (r) {
          statusNotice = r.ok ? ("已向成员 " + escapeHtml(q.member) + " 定向发送追问（r" + r.revision + "），等待对方作答") : escapeHtml(r.error.safeMessage);
          statusIsErr = !r.ok;
          client.refreshSnapshot().then(render);
        });
      });

      var pubBtn = body.querySelector("#ext36RoomPublishFinal");
      if (pubBtn) pubBtn.addEventListener("click", function () {
        var rp = roomState.hostRoutePreview;
        if (!rp) return;
        var pubFn = typeof client.publishOrQueue === "function" ? client.publishOrQueue : client.publishProposal;
        pubFn({
          proposalId: "room_pub_" + Date.now(),
          hardCheck: true,
          tripId: (currentFinalSnapshot() || {}).tripId || "trip_default",
          routeRevision: ((currentFinalSnapshot() || {}).routeRevision || 0) + 1,
          startMin: roomState.hostBaseCtx ? roomState.hostBaseCtx.startMin : 825,
          expectedReturnMin: rp.returnMin,
          returnBufferMin: rp.returnBufferMin || 5,
          routeSpotIds: rp.seqIds,
          plannedStays: rp.plannedStays || {},
          appliedDelays: rp.appliedDelays || [],
          timeline: rp.timeline || [],
          reason: "多人房间协同确认路线"
        }).then(function (r) {
          if (r.ok && window.LuminaV3UI) {
            window.LuminaV3UI.applyRoomAuthoritativeRoute({
              routeSpotIds: rp.seqIds, plannedStays: rp.plannedStays, appliedDelays: rp.appliedDelays,
              timeline: rp.timeline, expectedReturnMin: rp.returnMin, routeRevision: r.revision
            });
          }
          statusNotice = r.ok ? "正式路线已发布并同步到房间（r" + r.revision + "）" : "网络异常，已保存到本机待同步队列（重连后按原 ID 补发）";
          statusIsErr = !r.ok;
          client.refreshSnapshot().then(render);
        });
      });

      var applyLocal = body.querySelector("#ext36RoomApplyLocal");
      if (applyLocal) applyLocal.addEventListener("click", function () {
        var pub = snap && snap.publishedProposal;
        if (pub && window.LuminaV3UI && window.LuminaV3UI.applyRoomAuthoritativeRoute) {
          window.LuminaV3UI.applyRoomAuthoritativeRoute(pub);
          closeOverlay();
          window.LuminaV3UI.continueTrip();
        }
      });
      var openMapBtn = body.querySelector("#ext36RoomOpenMap");
      if (openMapBtn) openMapBtn.addEventListener("click", function () {
        var pub = snap && snap.publishedProposal;
        if (pub && window.LuminaV3UI) {
          window.LuminaV3UI.applyRoomAuthoritativeRoute(pub);
          closeOverlay();
          window.LuminaV3UI.projectToMainMap();
        }
      });
    }

    function startRoomSync() {
      var st = client.getState();
      if (!st.roomId) return;
      client.startSync({ isForeground: function () { return document.visibilityState === "visible"; } });
      if (st.sync && typeof st.sync.onEvent === "function") {
        st.sync.onEvent(function (ev) {
          if (ev && (ev.type === "event" || ev.type === "revision")) {
            client.refreshSnapshot().then(function () { if (overlayRoot) render(); });
          }
        });
      }
    }

    if (client.getState().roomId) {
      client.refreshSnapshot().then(render);
      startRoomSync();
    } else {
      render();
    }
  }

  /* ---------------- 4. 路线与交通（步行/驾车、每段耗时/距离/来源、人工修改/恢复、地图联动） ---------------- */
  function renderMatrixPanel() {
    var ctx = currentTripContext();
    var body = openOverlay("路线与交通", "切换步行或驾车，查看每段路程耗时与来源，支持人工修改单个方向耗时并即时重算返程。");
    if (!ctx || !ctx.edges || !Object.keys(ctx.edges).length) {
      if (!devMode()) {
        showState(body, "empty", "当前还没有行程路线。请先规划一次出行，生成路线后即可在此调整交通方式和路段耗时。");
        return;
      }
      fixtureBanner(body, "开发测试模式：本地样例路网，不参与正式求解");
      return;
    }
    var ui = window.LuminaV3UI;
    var curMode = (ui && ui.getState && ui.getState().transportMode) || "drive";
    var snap = currentFinalSnapshot();
    var seq = snap && snap.route && Array.isArray(snap.route.seqIds) ? snap.route.seqIds.map(String) : [];
    var fullPath = seq.length ? [String(ctx.meetingSpotId)].concat(seq).concat([String(ctx.meetingSpotId)]) : [];
    var spotNames = {};
    Object.keys(ctx.spotsById || {}).forEach(function (k) { spotNames[k] = ctx.spotsById[k].name || k; });

    function render() {
      var liveCtx = currentTripContext() || ctx;
      var liveSnap = currentFinalSnapshot();
      curMode = (ui && ui.getState && ui.getState().transportMode) || "drive";
      var html = "<div class='ext36-panel'><h3>交通方式</h3>" +
        "<div style='display:flex;gap:8px;flex-wrap:wrap'>" +
        "<button class='ext36-btn " + (curMode === "drive" ? "primary" : "") + "' id='ext37ModeDrive' style='flex:1'>🚗 驾车</button>" +
        "<button class='ext36-btn " + (curMode === "walk" ? "primary" : "") + "' id='ext37ModeWalk' style='flex:1'>🚶 步行</button>" +
        "</div>" +
        "<div class='ext36-dim' style='margin-top:6px'>当前预计返回：" + (liveSnap && liveSnap.route ? fmtMin(liveSnap.route.returnMin) : "尚未生成正式路线") + "</div></div>";

      html += "<div class='ext36-panel'><h3>当前行程路段明细（支持单方向修正）</h3><ul class='ext36-list'>";
      var shown = {};
      for (var i = 0; i < fullPath.length - 1; i++) {
        var k = fullPath[i] + "->" + fullPath[i + 1];
        if (shown[k]) continue;
        shown[k] = true;
        var e = liveCtx.edges[k];
        if (!e) continue;
        var srcTxt = e.source === "manual" ? "人工修改" : (e.source === "amap_drive" || e.source === "amap_walk" ? "高德真实路网" : "距离估算");
        var distTxt = typeof e.meters === "number" ? (" · 约 " + (e.meters >= 1000 ? (e.meters / 1000).toFixed(1) + " km" : e.meters + " m")) : "";
        html += "<li><div><b>" + escapeHtml(spotNames[fullPath[i]] || fullPath[i]) + " → " + escapeHtml(spotNames[fullPath[i + 1]] || fullPath[i + 1]) + "</b></div>" +
          "<div class='ext36-dim'>" + (curMode === "walk" ? "步行" : "驾车") + distTxt + " · " + e.minutes + " 分钟 · <span class='ext36-tag dim'>" + srcTxt + "</span></div>" +
          "<div style='display:flex;gap:6px;margin-top:6px'>" +
          "<input class='ext36-input' data-edit='" + escapeHtml(k) + "' type='number' min='1' max='600' value='" + e.minutes + "' style='max-width:110px;min-height:40px'>" +
          "<button class='ext36-btn ext36-apply-edge' data-key='" + escapeHtml(k) + "' style='width:auto;min-height:40px'>保存耗时</button>" +
          (e.source === "manual" ? "<button class='ext36-btn ext36-undo-edge' data-key='" + escapeHtml(k) + "' style='width:auto;min-height:40px'>恢复</button>" : "") +
          "</div></li>";
      }
      html += "</ul><div class='ext36-dim' id='ext37MatrixMsg' style='margin-top:6px'></div>" +
        "<div style='margin-top:10px'><button class='ext36-btn primary' id='ext37MatrixMap' style='width:100%'>🗺️ 在首页实时地图查看此路线</button></div></div>";

      body.innerHTML = html;
      body.querySelector("#ext37ModeDrive").addEventListener("click", function () { if (ui && ui.setTransportMode) ui.setTransportMode("drive"); render(); });
      body.querySelector("#ext37ModeWalk").addEventListener("click", function () { if (ui && ui.setTransportMode) ui.setTransportMode("walk"); render(); });
      body.querySelectorAll(".ext36-apply-edge").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var key = btn.getAttribute("data-key");
          var parts = key.split("->");
          var val = Number(body.querySelector("[data-edit='" + key + "']").value);
          var r = host.setEdgeOverride(parts[0], parts[1], val);
          body.querySelector("#ext37MatrixMsg").textContent = r.ok ? ("已更新单向耗时为 " + val + " 分钟并重算返程") : (r.error ? r.error.safeMessage : "修改失败");
          render();
        });
      });
      body.querySelectorAll(".ext36-undo-edge").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var parts = btn.getAttribute("data-key").split("->");
          host.clearEdgeOverride(parts[0], parts[1]);
          render();
        });
      });
      body.querySelector("#ext37MatrixMap").addEventListener("click", function () {
        closeOverlay();
        if (ui) ui.projectToMainMap();
      });
    }
    render();
  }

  /* ---------------- 5. AI 实时行程守护（开始/到达/记一笔/离开/延误/预览采纳/撤销/结束复盘） ---------------- */
  function renderGuardianPanel() {
    var snap = currentFinalSnapshot();
    if (!snap || !snap.route) {
      var b0 = openOverlay("行程守护", "");
      showState(b0, "empty", "请先规划并确认一条正式行程，即可开启实时守护。");
      return;
    }
    var body = openOverlay("行程守护", "记录到达、消费与离开；遇到延误先预览可行调整方案，确认后再同步更新地图、账本、房间与手表。");
    var trip = buildGuardianTripFromSnapshot(snap);
    if (!trip.ok) { showState(body, "failed", trip.reason || "行程数据不完整"); return; }
    // 记录初始快照供结束行程后真实复盘对比
    try {
      if (NS.v35review && NS.v35review.createTripReviewStore) {
        NS.v35review.createTripReviewStore({ storage: window.localStorage, userId: accountKey() || "guest" }).recordInitial(snap.tripId, snap);
      }
    } catch (e) { }
    guardianSession = NS.v34session.createSession({ trip: trip.trip, locationAuthorized: false });
    guardianSession.start();
    var pending = null;

    function render() {
      var st = guardianSession.getState();
      var liveSnap = currentFinalSnapshot() || snap;
      var nextStop = computeNextStop(liveSnap);
      var doneCount = (liveSnap.ctx && Array.isArray(liveSnap.ctx.completedStops)) ? liveSnap.ctx.completedStops.length : 0;
      var rsnap = st.phase === "active" ? guardianSession.assessRisk() : null;

      var html = "<div class='ext36-panel'><h3>守护状态：" + (st.phase === "active" ? "进行中" : st.phase === "paused" ? "已暂停" : "已结束") + " · r" + liveSnap.routeRevision + "</h3>" +
        "<div class='ext36-dim'>当前/下一站：<b>" + escapeHtml(nextStop ? nextStop.name : "全部站点已完成") + "</b><br>" +
        "预计返回：<b>" + fmtMin(rsnap && rsnap.ok ? rsnap.expectedReturnMin : liveSnap.route.returnMin) + "</b>" +
        (rsnap && rsnap.ok && rsnap.marginMin != null ? (" · 返程余量 " + (rsnap.marginMin >= 0 ? ("+" + rsnap.marginMin) : rsnap.marginMin) + " 分钟") : "") +
        "</div>" +
        "<div style='display:flex;gap:6px;flex-wrap:wrap;margin-top:8px'>" +
        "<button class='ext36-btn primary ext37-g-act' data-act='arrive' style='width:auto'>📍 确认到达</button>" +
        "<button class='ext36-btn ext37-g-act' data-act='pay' style='width:auto'>💰 记一笔</button>" +
        "<button class='ext36-btn ext37-g-act' data-act='leave' style='width:auto'>✅ 离开当前站</button>" +
        "<button class='ext36-btn ext37-g-act' data-act='pause' style='width:auto'>" + (st.phase === "paused" ? "继续守护" : "暂停") + "</button>" +
        "<button class='ext36-btn warn ext37-g-act' data-act='finish' style='width:auto'>🏁 结束并复盘</button>" +
        "</div></div>";

      html += "<div class='ext36-panel'><h3>上报真实延误并生成调整建议</h3>" +
        "<select class='ext36-input' id='ext36DelayLeg' style='margin-bottom:6px'>" +
        trip.legs.map(function (leg) {
          return "<option value='" + escapeHtml(leg.key) + "'>" + escapeHtml(edgeLabel(leg.key, trip.spotNames)) + "（当前 " + leg.minutes + " 分）</option>";
        }).join("") +
        "</select>" +
        "<div style='display:flex;gap:6px'><input class='ext36-input' id='ext36DelayMin' type='number' placeholder='延误分钟（如 23）' style='flex:1'>" +
        "<button class='ext36-btn primary' id='ext36ReportDelayBtn' style='width:auto'>上报延误</button></div></div>";

      html += "<div class='ext36-panel' id='ext36Props'><h3>调整建议</h3></div>";
      html += "<div class='ext36-panel'><div style='display:flex;gap:8px;flex-wrap:wrap'>" +
        "<button class='ext36-btn' id='ext37GuardMap' style='flex:1'>🗺️ 查看同步地图</button>" +
        "<button class='ext36-btn' id='ext37GuardUndo' style='width:auto'>↩ 撤销上次采纳</button>" +
        "</div></div>";

      body.innerHTML = html;

      body.querySelectorAll(".ext37-g-act").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-act");
          if (act === "arrive" && nextStop) {
            guardianSession.reportArrival(nextStop.spotId);
            alert("已记录到达「" + nextStop.name + "」");
          } else if (act === "pay") {
            closeOverlay();
            if (window.LuminaV3UI) window.LuminaV3UI.openLedger(doneCount);
            return;
          } else if (act === "leave") {
            if (window.LuminaV3UI && nextStop) {
              window.LuminaV3UI.markStopComplete(doneCount, "unpaid");
              var fSnap = currentFinalSnapshot();
              if (fSnap) { trip = buildGuardianTripFromSnapshot(fSnap); }
            }
          } else if (act === "pause") {
            if (st.phase === "paused") guardianSession.resume(); else guardianSession.pause();
          } else if (act === "finish") {
            guardianSession.end();
            if (companionHub && companionHub.unbind) companionHub.markOffline();
            if (window.LuminaV3UI) window.LuminaV3UI.finishCurrentTrip();
            openEntry("v37_history");
            return;
          }
          render();
        });
      });

      body.querySelector("#ext36ReportDelayBtn").addEventListener("click", function () {
        var legKey = body.querySelector("#ext36DelayLeg").value;
        var minVal = Number(body.querySelector("#ext36DelayMin").value);
        if (!isFinite(minVal) || !Number.isInteger(minVal) || minVal < 1 || minVal > 240) {
          alert("请输入 1..240 的整数延误分钟数");
          return;
        }
        guardianSession.reportDelay(legKey, minVal, "用户手动上报延误");
        pending = null;
        render();
      });
      body.querySelector("#ext37GuardMap").addEventListener("click", function () {
        closeOverlay();
        if (window.LuminaV3UI) window.LuminaV3UI.projectToMainMap();
      });
      body.querySelector("#ext37GuardUndo").addEventListener("click", function () {
        host.undoLastStep();
        var fresh = currentFinalSnapshot();
        if (fresh) { trip = buildGuardianTripFromSnapshot(fresh); }
        render();
      });

      var propsBody = body.querySelector("#ext36Props");
      if (pending) {
        propsBody.innerHTML = "<h3>预览调整方案（确认前不改正式路线）</h3>" +
          "<div class='ext36-dim'>方案：" + escapeHtml(pending.label) + "<br>调整后预计返回：<b>" + fmtMin(pending.expectedReturnMin) + "</b>" +
          (pending.lossNote ? "<br>" + escapeHtml(pending.lossNote) : "") + "</div>" +
          "<div style='display:flex;gap:8px;margin-top:8px'>" +
          "<button class='ext36-btn primary' id='ext37ConfirmAdopt' style='flex:1'>确认采用并同步全端</button>" +
          "<button class='ext36-btn' id='ext37CancelAdopt' style='width:auto'>取消预览</button></div>";
        propsBody.querySelector("#ext37ConfirmAdopt").addEventListener("click", function () {
          var res = host.adoptGuardianProposal(pending);
          if (!res.ok) { alert("采纳失败：" + (res.error ? res.error.safeMessage : "未知原因")); pending = null; render(); return; }
          pending = null;
          notifyTripAdopted(res.routeRevision);
          var fresh = currentFinalSnapshot();
          if (fresh) {
            trip = buildGuardianTripFromSnapshot(fresh);
            guardianSession.dispose();
            guardianSession = NS.v34session.createSession({ trip: trip.trip, locationAuthorized: false });
            guardianSession.start();
          }
          render();
        });
        propsBody.querySelector("#ext37CancelAdopt").addEventListener("click", function () { pending = null; render(); });
      } else {
        var props = generateGuardianProposals(trip);
        if (!props.length) {
          propsBody.innerHTML = "<h3>调整建议</h3><div class='ext36-dim'>上报延误后将基于当前真实进度自动生成可行调整方案。</div>";
        } else {
          propsBody.innerHTML = "<h3>可行调整建议（点击预览）</h3>" + props.map(function (p, i) {
            return "<div style='padding:8px 0;border-bottom:1px dashed rgba(15,118,110,.2)'><div><b>" + escapeHtml(p.label) + "</b> · 预计返回 " + fmtMin(p.expectedReturnMin) + "</div>" +
              (p.lossNote ? "<div class='ext36-dim'>" + escapeHtml(p.lossNote) + "</div>" : "") +
              "<button class='ext36-btn ext37-prev-prop' data-i='" + i + "' style='width:auto;min-height:40px;margin-top:4px'>预览方案</button></div>";
          }).join("");
          propsBody.querySelectorAll(".ext37-prev-prop").forEach(function (btn) {
            btn.addEventListener("click", function () {
              pending = props[Number(btn.getAttribute("data-i"))];
              render();
            });
          });
        }
      }
    }
    render();
  }

  function notifyTripAdopted(newRevision) {
    var snap = currentFinalSnapshot();
    try {
      if (snap && snap.route && NS.v35review && NS.v35review.createTripReviewStore) {
        NS.v35review.createTripReviewStore({ storage: window.localStorage, userId: accountKey() || "guest" }).recordFinal(snap.tripId, snap);
      }
    } catch (e) { }
    if (companionHub && companionHub.push && snap && snap.route) {
      var next = computeNextStop(snap);
      companionHub.push(NS.v36protocol.TYPES.RISK_SUMMARY, {
        kind: "route_updated",
        stopIndex: next ? next.spotId : null,
        note: "路线已更新 r" + newRevision + " · 预计返程 " + fmtMin(snap.route.returnMin)
      });
    }
    if (roomState.client && snap && snap.route) {
      var pubFn = typeof roomState.client.publishOrQueue === "function" ? roomState.client.publishOrQueue : roomState.client.publishProposal;
      pubFn({
        proposalId: "adopt_" + snap.routeRevision + "_" + Date.now(),
        hardCheck: true,
        tripId: snap.tripId,
        routeRevision: snap.routeRevision,
        matrixVersion: snap.matrixVersion,
        startMin: snap.startMin,
        expectedReturnMin: snap.route.returnMin,
        returnBufferMin: snap.route.returnBufferMin,
        routeSpotIds: snap.route.seqIds,
        plannedStays: snap.route.plannedStays || snap.plannedStays || {},
        appliedDelays: snap.route.appliedDelays || snap.appliedDelays || [],
        timeline: snap.route.timeline || [],
        reason: "行程守护动态调整 r" + snap.routeRevision
      }).then(function (r) {
        roomState.lastPublishedRevision = r.ok ? snap.routeRevision : roomState.lastPublishedRevision;
        roomState.pendingPublish = r.ok ? null : { routeRevision: snap.routeRevision };
      });
    }
  }

  function edgeLabel(key, spotNames) {
    var parts = String(key || "").split("->");
    return (spotNames[parts[0]] || parts[0] || "?") + " → " + (spotNames[parts[1]] || parts[1] || "?");
  }

  function buildGuardianTripFromSnapshot(snap) {
    if (!snap || !snap.route || !snap.ctx) return { ok: false, reason: "缺少正式路线快照" };
    var route = snap.route, ctx = snap.ctx;
    var seq = (route.seqIds || []).map(String);
    var meeting = String(ctx.meetingSpotId || "");
    if (!seq.length || !meeting) return { ok: false, reason: "路线缺少站序或集合点" };
    var spotsById = ctx.spotsById || {};
    var spotNames = {};
    Object.keys(spotsById).forEach(function (k) { spotNames[k] = spotsById[k].name || k; });
    var stays = {}, minStays = {};
    var snapStays = (route.plannedStays) || snap.plannedStays || {};
    for (var i = 0; i < seq.length; i++) {
      var sp = spotsById[seq[i]];
      if (!sp) return { ok: false, reason: "缺少站点：" + seq[i] };
      var ms = typeof sp.minStayMin === "number" && sp.minStayMin > 0 ? sp.minStayMin : 40;
      var ps = typeof snapStays[seq[i]] === "number" ? snapStays[seq[i]] : (typeof sp.plannedStayMin === "number" ? sp.plannedStayMin : ms);
      stays[seq[i]] = Math.max(ms, ps);
      minStays[seq[i]] = ms;
    }
    var members = (ctx.members || []).map(function (m) {
      return { id: String(m.id), prefs: m.prefs || [], hardExcl: m.hardExcl || [], returnByMin: m.returnByMin, departLastByMin: m.departLastByMin, budgetFen: m.budgetFen };
    });
    var returnByMin = typeof ctx.returnByMin === "number" ? ctx.returnByMin : null;
    if (returnByMin == null) {
      var per = members.map(function (m) { return m.returnByMin; }).filter(function (v) { return typeof v === "number"; });
      if (per.length) returnByMin = Math.min.apply(null, per);
    }
    var fullPath = [meeting].concat(seq).concat([meeting]);
    var legs = [], seen = {};
    for (var j = 0; j < fullPath.length - 1; j++) {
      var k = fullPath[j] + "->" + fullPath[j + 1];
      if (seen[k] || !ctx.edges[k]) continue;
      seen[k] = true;
      legs.push({ key: k, minutes: ctx.edges[k].minutes, source: ctx.edges[k].source || "estimated" });
    }
    return {
      ok: true,
      trip: {
        tripId: String(snap.tripId || "trip_default"),
        revision: typeof snap.routeRevision === "number" ? snap.routeRevision : 0,
        meetingSpotId: meeting, meetingName: snap.meetingName || null,
        startMin: Math.round(ctx.startMin), routeSeq: seq, stays: stays, minStays: minStays,
        edges: ctx.edges || {}, returnByMin: returnByMin, departLastByMin: null,
        bufferMin: typeof ctx.returnBufferMin === "number" ? ctx.returnBufferMin : 5,
        frozenVisitIds: (ctx.completedStops || []).map(function (c) { return String(c.spotId); }),
        members: members,
        groupBudget: { groupBudgetTotalFen: typeof ctx.groupBudgetTotalFen === "number" ? ctx.groupBudgetTotalFen : null },
        completedStops: JSON.parse(JSON.stringify(ctx.completedStops || []))
      },
      legs: legs, spotNames: spotNames, spotsById: spotsById,
      candidateSpotIds: Array.isArray(ctx.candidateSpotIds) ? ctx.candidateSpotIds.map(String) : []
    };
  }

  function generateGuardianProposals(tripWrap) {
    try {
      var trip = tripWrap.trip;
      var eng = NS.v34proposal.createProposalEngine({ engine: window.LuminaV3Engine });
      var replacementPool = tripWrap.candidateSpotIds.filter(function (id) { return trip.routeSeq.indexOf(id) < 0; });
      var st = guardianSession ? guardianSession.getState() : { extraDelays: [] };
      var lastDelay = st.extraDelays && st.extraDelays.length ? st.extraDelays[st.extraDelays.length - 1] : null;
      var delayKey = lastDelay ? lastDelay.edgeKey : (tripWrap.legs.length ? tripWrap.legs[tripWrap.legs.length - 1].key : null);
      var delayMin = lastDelay ? lastDelay.delayMin : 0;
      if (!delayKey) return [];
      var ctxSnap = currentTripContext() || {};
      var gen = eng.generate({
        tripId: trip.tripId, routeSeq: trip.routeSeq, meetingSpotId: trip.meetingSpotId,
        stays: trip.stays, minStays: trip.minStays, frozenVisitIds: trip.frozenVisitIds,
        startMin: trip.startMin, baseRevision: trip.revision,
        inputRevision: ctxSnap.inputRevision || 0, matrixVersion: ctxSnap.matrixVersion || 0,
        ledgerRevision: ctxSnap.ledgerRevision || 0, progressRevision: ctxSnap.progressRevision || 0,
        returnBufferMin: trip.bufferMin, extraDelays: st.extraDelays || [], replacementPool: replacementPool
      }, {
        spotsById: tripWrap.spotsById, edges: trip.edges, meetingSpotId: trip.meetingSpotId,
        startMin: trip.startMin, returnByMin: trip.returnByMin, returnBufferMin: trip.bufferMin,
        members: trip.members, completedStops: trip.completedStops,
        groupBudgetTotalFen: trip.groupBudget.groupBudgetTotalFen, spentTotalFen: ctxSnap.spentTotalFen || 0
      }, delayKey, delayMin, trip.groupBudget);
      return gen.ok ? gen.proposals.filter(function (p) { return Array.isArray(p.routeSeq) && p.routeSeq.length > 0; }) : [];
    } catch (e) { return []; }
  }

  /* ---------------- 6. 历史行程与真实旅行复盘（含重命名 / 再来一次） ---------------- */
  function renderHistoryRecapPanel() {
    var body = openOverlay("历史行程与旅行复盘", "基于真实已保存的初始/最终快照、到离站记录与账本生成复盘，绝不编造收益；支持「按此路线再来一次」（清空旧账本与完成状态）。");
    var ui = window.LuminaV3UI;
    var trips = ui && typeof ui.listTrips === "function" ? ui.listTrips() : [];
    var revStore = NS.v35review && NS.v35review.createTripReviewStore
      ? NS.v35review.createTripReviewStore({ storage: window.localStorage, userId: accountKey() || "guest" })
      : null;

    function render() {
      trips = ui && typeof ui.listTrips === "function" ? ui.listTrips() : [];
      var curSnap = currentFinalSnapshot();
      var curId = ui && ui.getState ? ui.getState().tripId : null;
      var html = "<div class='ext36-panel'><h3>当前行程真实复盘</h3>";
      if (curSnap && curSnap.route) {
        var diff = revStore ? revStore.computeReview(curSnap.tripId) : { ok: false };
        var sum = ui.getState().ledgerSummary || {};
        var done = (curSnap.ctx && Array.isArray(curSnap.ctx.completedStops)) ? curSnap.ctx.completedStops : [];
        html += "<div class='ext36-dim'>" +
          "路线站序：" + escapeHtml(curSnap.route.seqIds.map(function (s) { return (curSnap.ctx.spotsById[s] && curSnap.ctx.spotsById[s].name) || s; }).join(" → ")) + "<br>" +
          "最终预计返回：" + fmtMin(curSnap.route.returnMin) + " · 实际已付：" + fmtYuan(sum.paidNetTotalFen || 0) + " · 已完成 " + done.length + " 站<br>" +
          (diff.ok
            ? ("对比初始规划（r" + diff.initialRevision + " → r" + diff.finalRevision + "）：预计返程变化 " + (diff.returnDeltaMin >= 0 ? "+" : "") + diff.returnDeltaMin + " 分钟" +
              (diff.droppedStopIds.length ? " · 移除站点 " + escapeHtml(diff.droppedStopIds.join("、")) : "") +
              (diff.appliedDelaysTotalMin > 0 ? " · 累计记录延误 " + diff.appliedDelaysTotalMin + " 分钟" : ""))
            : "（尚无双版本变更记录，仅展示当前预计数据，不编造节省时间）") +
          "</div>" +
          "<div style='display:flex;gap:8px;margin-top:8px;flex-wrap:wrap'>" +
          "<button class='ext36-btn primary' id='ext37ReplayCur' style='flex:1'>🔁 按此路线再来一次（新账本）</button>" +
          "<button class='ext36-btn' id='ext37ShareCur' style='width:auto'>脱敏分享</button></div>";
      } else {
        html += "<div class='ext36-dim'>当前行程尚未生成正式路线。</div>";
      }
      html += "</div>";

      html += "<div class='ext36-panel'><h3>全部行程（" + trips.length + "）</h3>" +
        "<button class='ext36-btn primary' id='ext37NewTripBtn' style='width:100%;margin-bottom:8px'>+ 新建一次空白行程</button>";
      if (!trips.length) {
        html += "<div class='ext36-dim'>暂无历史行程记录。</div>";
      } else {
        html += "<ul class='ext36-list'>";
        trips.forEach(function (t) {
          var isCur = t.tripId === curId;
          html += "<li><div><b>" + escapeHtml(t.tripTitle || t.tripId) + "</b> " +
            (isCur ? "<span class='ext36-tag'>当前</span>" : "") +
            "<span class='ext36-tag dim'>" + (t.tripStatus === "finished" ? "已结束" : "进行中") + "</span></div>" +
            "<div class='ext36-dim'>站数 " + (t.stopCount || 0) + " · 已付 " + fmtYuan(t.spentTotalFen || 0) + " · r" + (t.routeRevision || 0) + "</div>" +
            "<div style='display:flex;gap:6px;margin-top:6px;flex-wrap:wrap'>" +
            "<button class='ext36-btn ext37-open-trip' data-tid='" + escapeHtml(t.tripId) + "' style='width:auto;min-height:38px;font-size:12.5px'>切换并打开</button>" +
            "<button class='ext36-btn ext37-rename-trip' data-tid='" + escapeHtml(t.tripId) + "' style='width:auto;min-height:38px;font-size:12.5px'>重命名</button>" +
            "<button class='ext36-btn ext37-clone-trip' data-tid='" + escapeHtml(t.tripId) + "' style='width:auto;min-height:38px;font-size:12.5px'>再来一次</button>" +
            "</div></li>";
        });
        html += "</ul>";
      }
      html += "</div>";
      body.innerHTML = html;

      var newBtn = body.querySelector("#ext37NewTripBtn");
      if (newBtn) newBtn.addEventListener("click", function () {
        ui.createNewTrip("清远出行 " + (trips.length + 1));
        closeOverlay();
        ui.open("input");
      });
      var repCur = body.querySelector("#ext37ReplayCur");
      if (repCur) repCur.addEventListener("click", function () {
        ui.cloneTripForReplay(curId);
        closeOverlay();
        ui.continueTrip();
      });
      var shCur = body.querySelector("#ext37ShareCur");
      if (shCur) shCur.addEventListener("click", function () {
        if (ui && typeof ui.shareDesensitized === "function") {
          ui.shareDesensitized();
        } else if (ui && ui.getState && ui.getState().finalRoute) {
          var el = document.getElementById("v3ShareBtn");
          if (el) el.click();
        }
      });
      body.querySelectorAll(".ext37-open-trip").forEach(function (btn) {
        btn.addEventListener("click", function () {
          ui.switchTrip(btn.getAttribute("data-tid"));
          closeOverlay();
          ui.continueTrip();
        });
      });
      body.querySelectorAll(".ext37-rename-trip").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var name = typeof prompt === "function" ? prompt("输入新行程名称：") : null;
          if (name && name.trim()) { ui.renameTrip(btn.getAttribute("data-tid"), name.trim()); render(); }
        });
      });
      body.querySelectorAll(".ext37-clone-trip").forEach(function (btn) {
        btn.addEventListener("click", function () {
          ui.cloneTripForReplay(btn.getAttribute("data-tid"));
          closeOverlay();
          ui.continueTrip();
        });
      });
    }
    render();
  }

  /* ---------------- 7. 偏好记忆与地点可信度 ---------------- */
  function renderMemoryPanel() {
    var body = openOverlay("偏好记忆与地点信息", "默认关闭跨行程记忆；主动保存后可在下次规划时选择「加入本次」或「忽略」，本次硬禁忌始终优先。");
    var acct = accountKey();
    var guest = !acct;
    var memApi = NS.v35memory.createMemory({ storage: guest ? null : window.localStorage, userId: acct || "guest_session" });

    function render() {
      var list = memApi.list();
      var tripCtx = currentTripContext();
      var memberIds = tripCtx && Array.isArray(tripCtx.members) ? tripCtx.members.map(function (m) { return String(m.id); }) : ["A", "B", "C"];
      var html = "<div class='ext36-panel'><h3>跨行程记忆：" + (memApi.isCrossTripEnabled() ? "已开启" : "已关闭（默认）") + "</h3>" +
        "<div class='ext36-dim' style='margin-bottom:6px'>" + (guest ? "未登录访客仅本次会话有效，登录后按账号严格隔离。" : "当前账号隔离保存，切号互不可见。") + "</div>" +
        "<button class='ext36-btn' id='ext36MemToggle' style='width:auto'>" + (memApi.isCrossTripEnabled() ? "撤回授权" : "开启跨行程记忆") + "</button></div>" +
        "<div class='ext36-panel'><h3>主动保存本次偏好</h3>" +
        "<select class='ext36-input' id='ext36MemMember' style='margin-bottom:6px'>" + memberIds.map(function (id) { return "<option value='" + escapeHtml(id) + "'>成员 " + escapeHtml(id) + "</option>"; }).join("") + "</select>" +
        "<input class='ext36-input' id='ext36MemTag' placeholder='标签（江景 / 咖啡 / 美食 / 公园 / 摄影 / 人文）' style='margin-bottom:6px'>" +
        "<button class='ext36-btn primary' id='ext36MemSave' style='width:auto'>保存偏好</button></div>" +
        "<div class='ext36-panel'><h3>已保存记忆（可加入本次规划或删除）</h3>" +
        (list.length ? "<ul class='ext36-list'>" + list.map(function (e) {
          return "<li><b>" + escapeHtml(e.memberId) + "</b> 偏好「" + escapeHtml(e.tag || "") + "」 · 确认 " + e.confirmCount + " 次 · 来源 " + escapeHtml(e.source || "manual") +
            "<div style='display:flex;gap:6px;margin-top:6px'>" +
            "<button class='ext36-btn primary ext37-mem-apply' data-mid='" + escapeHtml(e.memberId) + "' data-tag='" + escapeHtml(e.tag || "") + "' style='width:auto;min-height:38px;font-size:12px'>加入本次规划</button>" +
            "<button class='ext36-btn warn ext36-memdel' data-id='" + escapeHtml(e.entryId) + "' style='width:auto;min-height:38px;font-size:12px'>删除</button>" +
            "</div></li>";
        }).join("") + "</ul><button class='ext36-btn warn ext36-memclear' style='width:auto;margin-top:6px'>一键清空</button>"
          : "<div class='ext36-dim'>暂无保存的偏好记忆。</div>") + "</div>";
      body.innerHTML = html;

      body.querySelector("#ext36MemToggle").addEventListener("click", function () {
        if (memApi.isCrossTripEnabled()) memApi.disableCrossTrip(); else memApi.enableCrossTrip();
        render();
      });
      body.querySelector("#ext36MemSave").addEventListener("click", function () {
        var mid = body.querySelector("#ext36MemMember").value;
        var tag = body.querySelector("#ext36MemTag").value.trim();
        var r = memApi.save({ memberId: mid, field: "preferTag", tag: tag, origin: "explicit_user", source: "manual" });
        if (!r.ok) alert(r.error.safeMessage);
        render();
      });
      body.querySelectorAll(".ext37-mem-apply").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var mid = btn.getAttribute("data-mid");
          var tag = btn.getAttribute("data-tag");
          var st = window.LuminaV3UI && window.LuminaV3UI.getState ? window.LuminaV3UI.getState() : null;
          if (!st) return;
          // 硬限制始终优先：检查是否与本次 excludedTag 冲突
          var conflict = (st.facts || []).some(function (f) { return f.field === "excludedTag" && f.value === tag; });
          if (conflict) { alert("当前行程存在「严格不去 " + tag + "」硬限制，已优先保留硬限制，不加入该历史偏好。"); return; }
          st.facts.push({ member: mid, field: "preferTag", value: tag, kind: "soft", evidence: "从已保存偏好加入" });
          window.LuminaV3UI.saveDraft();
          alert("已将「" + tag + "」作为软偏好加入当前规划！");
        });
      });
      body.querySelectorAll(".ext36-memdel").forEach(function (btn) {
        btn.addEventListener("click", function () { memApi.remove(btn.getAttribute("data-id")); render(); });
      });
      var clr = body.querySelector(".ext36-memclear");
      if (clr) clr.addEventListener("click", function () { memApi.clearAll(); render(); });
    }
    render();
  }

  /* ---------------- 8. 手机与设备双向协同（使用真实行程；无真表时明确标注模拟手表预览） ---------------- */
  function renderCompanionPanel() {
    var body = openOverlay("设备协同（手机 ↔ 手表）", "下发当前真实行程的下一站提醒、风险预警与定向追问；手表回答需在手机二次确认后才进入正式求解。");
    var snap = currentFinalSnapshot();
    var uiState = window.LuminaV3UI && window.LuminaV3UI.getState ? window.LuminaV3UI.getState() : null;
    var activeQ = uiState && uiState.decision ? uiState.decision.topQuestion : null;
    var tripRef = snap ? { tripId: snap.tripId, revision: snap.routeRevision } : (uiState ? { tripId: uiState.tripId, revision: uiState.routeRevision } : null);

    if (!companionWatch && tripRef) {
      companionWatch = NS.v36watch.createSimulatedWatch({
        tripRef: tripRef,
        onSendToPhone: function (msg) {
          if (!companionHub) return;
          var stNow = window.LuminaV3UI && window.LuminaV3UI.getState ? window.LuminaV3UI.getState() : null;
          var curQ = stNow && stNow.decision ? stNow.decision.topQuestion : null;
          if (msg && msg.type === NS.v36protocol.TYPES.ANSWER_SELECT) {
            var res = companionHub.submitWatchAnswerToPhone(msg, {
              activeQuestion: curQ,
              targetMemberId: curQ ? curQ.member : null,
              phoneConfirmed: false
            });
            if (res.ok && res.pendingPhoneConfirm) {
              companionPendingConfirm = { msg: msg, optionIdx: res.optionIdx, question: curQ };
            }
          } else {
            companionHub.onDeviceMessage(msg);
          }
          if (overlayRoot) render();
        }
      });
      companionWatch.connect();
      companionHub = NS.v36hub.createDeviceHub({ transport: companionWatch.transport, trip: tripRef, boundMemberId: activeQ ? activeQ.member : "C" });
    }

    function render() {
      var liveSnap = currentFinalSnapshot();
      var liveUi = window.LuminaV3UI && window.LuminaV3UI.getState ? window.LuminaV3UI.getState() : null;
      var curQ = liveUi && liveUi.decision ? liveUi.decision.topQuestion : null;
      var nextStop = computeNextStop(liveSnap);
      var st = companionHub ? companionHub.getState() : { deviceState: "disconnected" };

      var html = "<div class='ext36-panel'><h3>真实设备状态</h3>" +
        "<div class='ext36-dim'>当前未检测到已配对的真实 OPPO / Wear 手表 SDK，以下提供<b>明确标注的【模拟手表（开发预览）】</b>，使用你的<b>当前真实行程数据</b>进行双向交互演示。</div></div>";

      // 手机侧二次确认卡（手表选了答案后出现在这里！）
      if (companionPendingConfirm && companionPendingConfirm.question) {
        var pq = companionPendingConfirm.question;
        var chosenOpt = pq.options[companionPendingConfirm.optionIdx];
        html += "<div class='ext36-panel' style='border:2px solid #0f766e;background:#f0fdfa'><h3>📱 手机确认：收到手表回传答案</h3>" +
          "<div class='ext36-dim'>问题：" + escapeHtml(pq.prompt) + "<br>手表已选：<b>" + escapeHtml(chosenOpt ? chosenOpt.label : "") + "</b>（尚未修改正式路线）</div>" +
          "<div style='display:flex;gap:8px;margin-top:8px'>" +
          "<button class='ext36-btn primary' id='ext37PhoneConfirmWatchAns' style='flex:1'>在手机确认此回答（执行求解）</button>" +
          "<button class='ext36-btn' id='ext37PhoneRejectWatchAns' style='width:auto'>取消</button></div></div>";
      }

      html += "<div class='ext36-panel'><h3>手机侧控制（真实行程）</h3>" +
        "<div class='ext36-dim'>连接状态：<b>" + escapeHtml(st.deviceState) + "</b>" +
        (liveSnap && liveSnap.route ? (" · 当前行程 r" + liveSnap.routeRevision + " · 下一站：" + escapeHtml(nextStop ? nextStop.name : "返程")) : " · 当前无正式路线") + "</div>" +
        "<div style='display:flex;gap:6px;flex-wrap:wrap;margin-top:8px'>" +
        "<button class='ext36-btn primary' id='ext37WBind' style='width:auto'>" + (st.deviceState === "connected" ? "已绑定模拟表" : "绑定模拟手表") + "</button>" +
        "<button class='ext36-btn' id='ext37WPushNext' style='width:auto'>下发下一站提醒</button>" +
        "<button class='ext36-btn' id='ext37WPushQ' style='width:auto'>下发当前追问</button>" +
        "<button class='ext36-btn warn' id='ext37WUnbind' style='width:auto'>解绑</button>" +
        "</div></div>";

      // 模拟手表双向屏
      var inbox = companionWatch ? companionWatch.getInbox() : [];
      html += "<div class='ext37-watch-box'><div style='font-size:12px;color:#38bdf8;font-weight:700;margin-bottom:6px'>⌚ 【模拟手表（开发预览）】收件箱（" + inbox.length + "）</div>";
      if (!inbox.length) {
        html += "<div style='font-size:12.5px;opacity:.75'>请先绑定模拟手表，再点击上方「下发下一站提醒」或「下发当前追问」。</div>";
      } else {
        inbox.slice(-4).reverse().forEach(function (m) {
          html += "<div style='padding:8px;border-radius:12px;background:#1e293b;margin-bottom:6px;font-size:12.5px'>" +
            "<div><b>" + escapeHtml(m.type) + "</b> · r" + m.revision + "</div>" +
            "<div style='opacity:.85;margin:3px 0'>" + escapeHtml(m.payload && (m.payload.prompt || m.payload.stopName || m.payload.note) || "行程通知") + "</div>" +
            "<div style='display:flex;gap:6px;flex-wrap:wrap'>" +
            "<button class='ext36-btn ext37-w-read' data-mid='" + escapeHtml(m.messageId) + "' style='min-height:34px;padding:2px 10px;font-size:11.5px'>已读（不改线）</button>";
          if (m.type === NS.v36protocol.TYPES.DIRECTED_QUESTION && m.payload && Array.isArray(m.payload.options)) {
            m.payload.options.forEach(function (o, oi) {
              html += "<button class='ext36-btn primary ext37-w-ans' data-mid='" + escapeHtml(m.messageId) + "' data-oid='" + escapeHtml(o.optionId || ("opt_" + oi)) + "' style='min-height:34px;padding:2px 10px;font-size:11.5px'>选：" + escapeHtml(o.label) + "</button>";
            });
          }
          html += "</div></div>";
        });
      }
      html += "</div>";
      body.innerHTML = html;

      var confBtn = body.querySelector("#ext37PhoneConfirmWatchAns");
      if (confBtn && companionPendingConfirm) {
        confBtn.addEventListener("click", function () {
          var p = companionPendingConfirm;
          var res = companionHub.submitWatchAnswerToPhone(p.msg, {
            activeQuestion: p.question,
            targetMemberId: p.question ? p.question.member : null,
            phoneConfirmed: true,
            onConfirmAnswer: function (idx) { return host.chooseOption(idx); }
          });
          companionPendingConfirm = null;
          if (res.ok) {
            alert("已在手机确认手表回答并重新计算正式路线！");
            closeOverlay();
            if (window.LuminaV3UI) window.LuminaV3UI.continueTrip();
            return;
          }
          render();
        });
      }
      var rejBtn = body.querySelector("#ext37PhoneRejectWatchAns");
      if (rejBtn) rejBtn.addEventListener("click", function () { companionPendingConfirm = null; render(); });

      body.querySelector("#ext37WBind").addEventListener("click", function () {
        if (!companionHub || !companionWatch) { alert("请先创建或打开一个行程"); return; }
        companionWatch.connect();
        companionHub.bind(companionWatch.deviceId, companionWatch.label);
        render();
      });
      body.querySelector("#ext37WUnbind").addEventListener("click", function () {
        if (companionHub) companionHub.unbind();
        companionPendingConfirm = null;
        render();
      });
      body.querySelector("#ext37WPushNext").addEventListener("click", function () {
        if (!companionHub || !nextStop) { alert("请先绑定设备并确保有未完成站点"); return; }
        var r = companionHub.push(NS.v36protocol.TYPES.NEXT_STOP, { stopId: nextStop.spotId, stopName: nextStop.name, arriveByMin: nextStop.arriveMin, departByMin: nextStop.departMin });
        if (!r.ok) alert(r.error.safeMessage);
        render();
      });
      body.querySelector("#ext37WPushQ").addEventListener("click", function () {
        if (!companionHub || !curQ) { alert("当前没有活跃的「只问一句」待确认问题（可在规划页出现追问时下发）"); return; }
        companionHub.bindMember(curQ.member);
        var r = companionHub.push(NS.v36protocol.TYPES.DIRECTED_QUESTION, {
          questionId: curQ.id, prompt: curQ.prompt,
          options: curQ.options.map(function (o, i) { return { optionId: "opt_" + i, label: o.label }; })
        });
        if (!r.ok) alert(r.error.safeMessage);
        render();
      });
      body.querySelectorAll(".ext37-w-read").forEach(function (btn) {
        btn.addEventListener("click", function () {
          companionWatch.markRead(btn.getAttribute("data-mid"));
          alert("手表已回传已读 ack（不会修改正式路线）");
          render();
        });
      });
      body.querySelectorAll(".ext37-w-ans").forEach(function (btn) {
        btn.addEventListener("click", function () {
          companionWatch.selectAnswer(btn.getAttribute("data-mid"), btn.getAttribute("data-oid"));
          render();
        });
      });
    }
    render();
  }

  /* ---------------- 结果页悬浮「开始守护」条 + 启动 ---------------- */
  function ensureGuardianBar() {
    var ui = window.LuminaV3UI;
    var shouldShow = false;
    try {
      shouldShow = isFormalEntryEnabled("v34_guardian") && ui && ui.getState && ui.getState().open && ui.getState().step === "result" && currentFinalSnapshot() && !overlayRoot;
    } catch (e) { shouldShow = false; }
    if (shouldShow && !guardianBar) {
      guardianBar = document.createElement("button");
      guardianBar.className = "ext36-btn primary ext36-root";
      guardianBar.textContent = "🛡️ 行程守护";
      guardianBar.style.cssText = "position:fixed;right:14px;bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:10000;border:none;box-shadow:0 8px 20px rgba(15,118,110,.35);min-height:44px;padding:8px 14px";
      guardianBar.addEventListener("click", function () { openEntry("v34_guardian"); });
      document.body.appendChild(guardianBar);
    } else if (!shouldShow && guardianBar) {
      guardianBar.remove();
      guardianBar = null;
    }
  }

  function boot() {
    if (!document.body) { setTimeout(boot, 200); return; }
    ensureHomeCards();
    var about = Array.prototype.find.call(document.querySelectorAll(".homeCard h3"), function (h) {
      return h.textContent.indexOf("关于 Lumina 同行") === 0;
    });
    if (about) {
      var card = about.closest(".homeCard");
      var btn = document.createElement("button");
      btn.className = "ext36-btn";
      btn.style.cssText = "width:auto;margin-top:10px;min-height:40px;font-size:13px";
      btn.textContent = "🧪 开发者设置与功能开关";
      btn.addEventListener("click", function () {
        var existing = document.getElementById("ext36FlagsPanel");
        if (existing) { existing.remove(); return; }
        card.appendChild(ensureFlagsPanel());
      });
      card.appendChild(btn);
    }
    setInterval(ensureGuardianBar, 1200);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
