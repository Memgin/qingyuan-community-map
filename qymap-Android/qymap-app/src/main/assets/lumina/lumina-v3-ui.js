/* =====================================================================
 * Lumina 同行 v3.0 —— 「只问一句」交互控制器（G1 + G2 + G3）
 * 挂载于现有 Lumina 同行内部（实验入口，可随时返回原 v2.4 流程）。
 * ===================================================================== */
(function () {
  "use strict";

  var E = window.LuminaV3Engine;
  if (!E) return;

  var DRAFT_STORAGE_KEY = "lumina-v3-draft-v2";
  var TRIPS_INDEX_KEY = "lumina-v3-trips-v1";
  var TRIP_ITEM_PREFIX = "lumina-v3-trip-v1:";
  var V3 = {
    open: false,
    step: "input", // input | review | decide | result | ledger
    tripId: "trip_default",
    tripTitle: "清远社区同行",
    tripStatus: "active", // active | finished
    transportMode: "drive", // drive | walk
    visitSeq: 0,
    ledgerForm: null, // 交互式「记一笔」表单状态
    txActionForm: null, // 交互式「部分退款 / 更正账单」表单状态
    requestSeq: 0,
    inputRevision: 0,
    inFlight: false,
    activeController: null,
    activeTimer: null,
    aiCallCount: 0,
    cloudOptIn: false,
    parseSource: "local", // local | cloud | manual
    cloudNotice: "",
    timePeriod: "下午",
    startMin: 825, // 13:45 默认（支持 13:30 / 13:45 / 14:00 一键切换验证）
    earlyReturnByMin: null,
    meetingName: "清远江滨公园集合点",
    meetingLng: 113.056,
    meetingLat: 23.6818,
    members: [
      { id: "A", name: "A", text: "我最迟得在下午四点一刻赶回集合的地方。" },
      { id: "B", name: "B", text: "我们仨加起来最多花九十块。" },
      { id: "C", name: "C", text: "最好少走，但绝对不爬山，我四点要走。" }
    ],
    facts: [],
    questions: [],
    conflicts: [],
    missing: [],
    dismissedMissing: [],
    answeredMap: {}, // { [qid]: { questionId, member, optionIdx, option } }
    skippedIds: {},
    lastTrace: null,
    highlightEvidence: null,
    decision: null,
    activeBranch: "A",
    selectedAnswer: null,
    finalRoute: null,
    finalCtx: null,
    routeStale: false,
    // v3.6.1-rc2 完整 6 维版本控制（tripId / inputRevision / routeRevision / matrixVersion / ledgerRevision / progressRevision）
    routeRevision: 0,
    matrixVersion: 0,
    ledgerRevision: 0,
    progressRevision: 0,
    edgeOverrides: {},
    plannedVisitIds: [],
    visitIdBySpotId: {},
    plannedStays: {},
    appliedDelays: [],
    adoptedProposalIds: {},
    fightResult: null,
    completedCount: 0,
    completedStops: [], // 仅记录进度：[{ visitId, spotId, name, arriveMin, departMin, paymentState, confirmedSettled, estimatedTotalFen }]
    expenseLedger: E.createEmptyLedger("trip_default"), // 独立费用账本（与进度解耦）
    ledgerSummary: null,
    ledgerError: "",
    pendingCompleteStopIdx: null, // 点击完成时弹出确认已支付/尚未支付/费用待确认
    memberSpentFen: {},
    spentTotalFen: 0,
    customSnapshot: null,
    history: []
  };
  var tripAdoptedListeners = [];

  function notifyTripAdopted(event) {
    tripAdoptedListeners.forEach(function (fn) {
      try { fn(event); } catch (e) { /* 单个监听异常不破坏主流程 */ }
    });
  }

  function snapshotPersistableState() {
    return JSON.parse(JSON.stringify({
      step: V3.step,
      tripId: V3.tripId,
      visitSeq: V3.visitSeq,
      inputRevision: V3.inputRevision,
      routeRevision: V3.routeRevision,
      matrixVersion: V3.matrixVersion,
      ledgerRevision: V3.ledgerRevision,
      progressRevision: V3.progressRevision,
      edgeOverrides: V3.edgeOverrides,
      plannedVisitIds: V3.plannedVisitIds,
      visitIdBySpotId: V3.visitIdBySpotId,
      plannedStays: V3.plannedStays,
      appliedDelays: V3.appliedDelays,
      adoptedProposalIds: V3.adoptedProposalIds,
      completedStops: V3.completedStops,
      expenseLedger: V3.expenseLedger,
      pendingCompleteStopIdx: V3.pendingCompleteStopIdx,
      finalRoute: V3.finalRoute,
      finalCtx: V3.finalCtx,
      routeStale: V3.routeStale,
      history: V3.history
    }));
  }

  function restorePersistableState(snap) {
    if (!snap) return;
    V3.step = snap.step;
    V3.tripId = snap.tripId;
    V3.visitSeq = snap.visitSeq;
    V3.inputRevision = snap.inputRevision;
    V3.routeRevision = snap.routeRevision;
    V3.matrixVersion = snap.matrixVersion;
    V3.ledgerRevision = snap.ledgerRevision;
    V3.progressRevision = snap.progressRevision;
    V3.edgeOverrides = snap.edgeOverrides || {};
    V3.plannedVisitIds = snap.plannedVisitIds || [];
    V3.visitIdBySpotId = snap.visitIdBySpotId || {};
    V3.plannedStays = snap.plannedStays || {};
    V3.appliedDelays = snap.appliedDelays || [];
    V3.adoptedProposalIds = snap.adoptedProposalIds || {};
    V3.completedStops = snap.completedStops || [];
    V3.expenseLedger = snap.expenseLedger || E.createEmptyLedger(V3.tripId);
    V3.pendingCompleteStopIdx = snap.pendingCompleteStopIdx;
    V3.finalRoute = snap.finalRoute;
    V3.finalCtx = snap.finalCtx;
    V3.routeStale = snap.routeStale === true;
    V3.history = snap.history || [];
    recomputeSpentLedger();
  }

  function ensureVisitIdsForSeq(seqIds) {
    if (!Array.isArray(seqIds)) return [];
    V3.visitIdBySpotId = V3.visitIdBySpotId || {};
    var prevIds = Array.isArray(V3.plannedVisitIds) ? V3.plannedVisitIds : [];
    var out = [];
    for (var i = 0; i < seqIds.length; i++) {
      var sid = String(seqIds[i]);
      var vid = null;
      if (V3.completedStops && V3.completedStops[i] && String(V3.completedStops[i].spotId) === sid && V3.completedStops[i].visitId) {
        vid = String(V3.completedStops[i].visitId);
      } else if (V3.visitIdBySpotId[sid]) {
        vid = String(V3.visitIdBySpotId[sid]);
      } else if (prevIds[i]) {
        vid = String(prevIds[i]);
      } else {
        vid = "v_" + V3.tripId + "_" + sid + "_" + (++V3.visitSeq);
      }
      V3.visitIdBySpotId[sid] = vid;
      out.push(vid);
    }
    V3.plannedVisitIds = out;
    return out;
  }

  function notifyNativeChromeHidden(hidden) {
    try {
      if (window.Android && typeof window.Android.setChromeHidden === "function") {
        window.Android.setChromeHidden(Boolean(hidden));
      }
    } catch (e) { }
  }

  function getMemberIds() {
    return (V3.members || []).map(function (m) { return String(m.id); });
  }

  function cancelActiveRequest(reason) {
    V3.requestSeq += 1;
    if (V3.activeTimer) {
      clearTimeout(V3.activeTimer);
      V3.activeTimer = null;
    }
    if (V3.activeController) {
      try { V3.activeController.abort(); } catch (e) { }
      V3.activeController = null;
    }
    V3.inFlight = false;
    if (reason) {
      V3.lastTrace = V3.lastTrace || {};
      V3.lastTrace.cancelledReason = reason;
    }
  }

  function markInputDirty(reason) {
    V3.inputRevision += 1;
    if (V3.inFlight) {
      cancelActiveRequest(reason || "input_changed");
      V3.cloudNotice = "需求已变更，已取消旧的云端 AI 请求";
    }
  }

  function recomputeSpentLedger() {
    var summary = E.summarizeExpenseLedger(V3.expenseLedger, getMemberIds());
    V3.ledgerSummary = summary;
    V3.spentTotalFen = summary.paidNetTotalFen;
    V3.memberSpentFen = summary.memberPaidNetFen;
    V3.completedCount = (V3.completedStops || []).length;
    return V3.spentTotalFen;
  }

  function saveDraft(strictThrow) {
    try {
      if (typeof localStorage === "undefined") return true;
      var payload = {
        schemaVersion: 5,
        tripId: V3.tripId,
        tripTitle: V3.tripTitle || "清远社区同行",
        tripStatus: V3.tripStatus || "active",
        transportMode: V3.transportMode || "drive",
        updatedAt: new Date().toISOString(),
        visitSeq: V3.visitSeq,
        startMin: V3.startMin,
        earlyReturnByMin: V3.earlyReturnByMin,
        members: V3.members,
        facts: V3.facts,
        questions: V3.questions,
        missing: V3.missing,
        dismissedMissing: V3.dismissedMissing,
        answeredMap: V3.answeredMap,
        skippedIds: V3.skippedIds,
        completedStops: V3.completedStops,
        expenseLedger: V3.expenseLedger,
        spentTotalFen: V3.spentTotalFen,
        // v3.6.1-rc2：6 维版本、稳定访问 ID、停留时间与延误原子持久化
        inputRevision: V3.inputRevision,
        routeRevision: V3.routeRevision,
        matrixVersion: V3.matrixVersion,
        ledgerRevision: V3.ledgerRevision,
        progressRevision: V3.progressRevision,
        edgeOverrides: V3.edgeOverrides,
        plannedVisitIds: V3.plannedVisitIds,
        visitIdBySpotId: V3.visitIdBySpotId,
        plannedStays: V3.plannedStays,
        appliedDelays: V3.appliedDelays,
        adoptedProposalIds: V3.adoptedProposalIds,
        finalRoute: V3.finalRoute ? JSON.parse(JSON.stringify(V3.finalRoute)) : null,
        finalCtx: V3.finalCtx ? JSON.parse(JSON.stringify(V3.finalCtx)) : null,
        routeStale: V3.routeStale === true,
        parseSource: V3.parseSource,
        lastTrace: V3.lastTrace
      };
      var serialized = JSON.stringify(payload);
      localStorage.setItem(DRAFT_STORAGE_KEY, serialized);
      // v3.7.0：按 tripId 同步写入多行程索引（不串费用与成员，失败时随主写一并抛出回滚）
      try {
        localStorage.setItem(TRIP_ITEM_PREFIX + V3.tripId, serialized);
        var idxRaw = localStorage.getItem(TRIPS_INDEX_KEY);
        var idx = idxRaw ? JSON.parse(idxRaw) : [];
        if (!Array.isArray(idx)) idx = [];
        var nextStopName = null;
        if (V3.finalRoute && Array.isArray(V3.finalRoute.timeline)) {
          var doneN = (V3.completedStops || []).length;
          if (V3.finalRoute.timeline[doneN]) nextStopName = V3.finalRoute.timeline[doneN].name;
        }
        var meta = {
          tripId: V3.tripId,
          tripTitle: V3.tripTitle || "清远社区同行",
          tripStatus: V3.tripStatus || "active",
          routeRevision: V3.routeRevision || 0,
          hasRoute: Boolean(V3.finalRoute && V3.finalRoute.seqIds && V3.finalRoute.seqIds.length),
          stopCount: V3.finalRoute && V3.finalRoute.seqIds ? V3.finalRoute.seqIds.length : 0,
          completedCount: (V3.completedStops || []).length,
          nextStopName: nextStopName,
          returnMin: V3.finalRoute && typeof V3.finalRoute.returnMin === "number" ? V3.finalRoute.returnMin : null,
          spentTotalFen: V3.spentTotalFen || 0,
          groupBudgetTotalFen: V3.finalCtx && typeof V3.finalCtx.groupBudgetTotalFen === "number" ? V3.finalCtx.groupBudgetTotalFen : null,
          updatedAt: payload.updatedAt
        };
        var pos = -1;
        for (var ii = 0; ii < idx.length; ii++) { if (idx[ii] && idx[ii].tripId === V3.tripId) { pos = ii; break; } }
        if (pos >= 0) idx[pos] = meta; else idx.unshift(meta);
        if (idx.length > 30) idx = idx.slice(0, 30);
        localStorage.setItem(TRIPS_INDEX_KEY, JSON.stringify(idx));
      } catch (idxErr) {
        if (strictThrow) throw idxErr;
      }
      return true;
    } catch (e) {
      if (strictThrow) throw e;
      return false;
    }
  }

  function loadDraft() {
    try {
      if (typeof localStorage === "undefined") return false;
      var raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (!raw) return false;
      var d = JSON.parse(raw);
      if (!d || typeof d !== "object") return false;
      if (typeof d.tripId === "string" && d.tripId) V3.tripId = d.tripId;
      if (typeof d.tripTitle === "string" && d.tripTitle) V3.tripTitle = d.tripTitle;
      V3.tripStatus = d.tripStatus === "finished" ? "finished" : "active";
      V3.transportMode = d.transportMode === "walk" ? "walk" : "drive";
      if (typeof d.visitSeq === "number" && isFinite(d.visitSeq)) V3.visitSeq = d.visitSeq;
      if (typeof d.startMin === "number" && isFinite(d.startMin)) V3.startMin = d.startMin;
      V3.earlyReturnByMin = (typeof d.earlyReturnByMin === "number" && isFinite(d.earlyReturnByMin)) ? d.earlyReturnByMin : null;
      if (Array.isArray(d.members) && d.members.length) V3.members = d.members;
      if (Array.isArray(d.facts)) V3.facts = d.facts;
      if (Array.isArray(d.questions)) V3.questions = d.questions;
      if (Array.isArray(d.missing)) V3.missing = d.missing;
      if (Array.isArray(d.dismissedMissing)) V3.dismissedMissing = d.dismissedMissing;
      if (d.answeredMap && typeof d.answeredMap === "object") V3.answeredMap = d.answeredMap;
      if (d.skippedIds && typeof d.skippedIds === "object") V3.skippedIds = d.skippedIds;
      if (typeof d.parseSource === "string") V3.parseSource = d.parseSource;
      if (d.lastTrace && typeof d.lastTrace === "object") V3.lastTrace = d.lastTrace;
      // v3.6.1-rc2：恢复 6 维版本、访问 ID、停留时间与正式路线
      if (typeof d.inputRevision === "number" && isFinite(d.inputRevision) && d.inputRevision >= 0) {
        V3.inputRevision = Math.round(d.inputRevision);
      }
      if (typeof d.routeRevision === "number" && isFinite(d.routeRevision) && d.routeRevision >= 0) {
        V3.routeRevision = Math.round(d.routeRevision);
      }
      if (typeof d.matrixVersion === "number" && isFinite(d.matrixVersion) && d.matrixVersion >= 0) {
        V3.matrixVersion = Math.round(d.matrixVersion);
      }
      if (typeof d.ledgerRevision === "number" && isFinite(d.ledgerRevision) && d.ledgerRevision >= 0) {
        V3.ledgerRevision = Math.round(d.ledgerRevision);
      }
      if (typeof d.progressRevision === "number" && isFinite(d.progressRevision) && d.progressRevision >= 0) {
        V3.progressRevision = Math.round(d.progressRevision);
      }
      if (d.edgeOverrides && typeof d.edgeOverrides === "object") V3.edgeOverrides = d.edgeOverrides;
      if (Array.isArray(d.plannedVisitIds)) V3.plannedVisitIds = d.plannedVisitIds.slice();
      if (d.visitIdBySpotId && typeof d.visitIdBySpotId === "object") V3.visitIdBySpotId = d.visitIdBySpotId;
      if (d.plannedStays && typeof d.plannedStays === "object") V3.plannedStays = d.plannedStays;
      if (Array.isArray(d.appliedDelays)) V3.appliedDelays = d.appliedDelays.slice();
      if (d.adoptedProposalIds && typeof d.adoptedProposalIds === "object") V3.adoptedProposalIds = d.adoptedProposalIds;
      if (d.finalRoute && d.finalRoute.seqIds && Array.isArray(d.finalRoute.timeline)) {
        V3.finalRoute = d.finalRoute;
        if (d.finalCtx && d.finalCtx.spotsById) V3.finalCtx = d.finalCtx;
        V3.routeStale = d.routeStale === true;
      }

      // 版本化迁移（保留原始快照，绝不默认归零、重复相加或伪造交易）
      var mig = E.migrateLegacyDraftV3(d, getMemberIds());
      V3.expenseLedger = mig.ledger;
      V3.completedStops = mig.completedStops;
      recomputeSpentLedger();
      return true;
    } catch (e) { return false; }
  }

  var AUTH_TOKEN_KEY = "qingyuan-auth-token";
  function readSharedAuthToken() {
    try {
      // 仅在受信任同源 https://qymap.pages.dev 下读取与主站共享的登录态，绝不通过 JS Bridge 暴露或跨源传输
      if (window.location && window.location.origin === "https://qymap.pages.dev") {
        return localStorage.getItem(AUTH_TOKEN_KEY) || "";
      }
    } catch (e) { }
    return "";
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function haversineKm(a, b) {
    var rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad;
    var dLng = (b.lng - a.lng) * rad;
    var lat1 = a.lat * rad;
    var lat2 = b.lat * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  }

  /* 基于真实社区点位（HOME_SPOTS + P.favorites）构建候选池与通行边快照 */
  function buildSpotSnapshot() {
    if (V3.customSnapshot) {
      var customEdges = JSON.parse(JSON.stringify(V3.customSnapshot.edges || {}));
      var cOvCount = 0;
      Object.keys(V3.edgeOverrides || {}).forEach(function (key) {
        var ov = V3.edgeOverrides[key];
        if (!ov || typeof ov.minutes !== "number" || !isFinite(ov.minutes) || ov.minutes <= 0) return;
        if (!customEdges[key]) return;
        customEdges[key] = {
          mode: customEdges[key].mode || "fixture",
          minutes: Math.round(ov.minutes),
          source: "manual",
          updatedAt: ov.updatedAt || new Date().toISOString(),
          previousMinutes: customEdges[key].minutes
        };
        cOvCount++;
      });
      return Object.assign({}, V3.customSnapshot, {
        edges: customEdges,
        matrixVersion: V3.matrixVersion,
        manualEdgeCount: cOvCount
      });
    }
    var spots = [];
    var seen = {};
    var meetId = "meet_0";
    spots.push({
      spotId: meetId,
      name: V3.meetingName,
      lng: V3.meetingLng,
      lat: V3.meetingLat,
      tags: [],
      minStayMin: 0,
      costFen: 0,
      source: "meeting",
      walkIntensity: "low"
    });

    function inferTags(name, tagsArr, cat) {
      var out = Array.isArray(tagsArr) ? tagsArr.slice() : [];
      var s = String(name || "") + " " + String(cat || "") + " " + out.join(" ");
      if (/江|滨|湖|桥|北江|南岸/.test(s) && out.indexOf("江景") < 0) out.push("江景");
      if (/咖啡|茶|饮|甜品/.test(s) && out.indexOf("咖啡") < 0) out.push("咖啡");
      if (/山|峡|攀|登|爬/.test(s) && out.indexOf("爬山") < 0) out.push("爬山");
      if (/漂流/.test(s) && out.indexOf("漂流") < 0) out.push("漂流");
      if (/公园|湿地|绿道/.test(s) && out.indexOf("公园") < 0) out.push("公园");
      if (/美食|鸡|火锅|小吃|餐|food/.test(s) && out.indexOf("美食") < 0) out.push("美食");
      if (/拍照|打卡|塔|广场|scenic/.test(s) && out.indexOf("摄影") < 0) out.push("摄影");
      if (/书|馆|古|村|庙/.test(s) && out.indexOf("人文") < 0) out.push("人文");
      return out;
    }

    function addCandidate(raw, srcLabel) {
      if (!raw || !isFinite(+raw.lng) || !isFinite(+raw.lat)) return;
      var sid = String(raw.spotId || raw.key || (srcLabel + "_" + (raw.id || raw.name)));
      if (seen[sid]) return;
      seen[sid] = true;
      var tags = inferTags(raw.name, raw.tags, raw.category);
      var isMountain = tags.indexOf("爬山") >= 0;
      spots.push({
        spotId: sid,
        name: String(raw.name || "清远地点"),
        lng: +raw.lng,
        lat: +raw.lat,
        tags: tags,
        minStayMin: typeof raw.stay === "number" && raw.stay > 0 ? raw.stay : (isMountain ? 75 : 40),
        // 严禁把未知费用静默默认为 0 元：真实点位未录入价格时标记为 null（待核实）
        costFen: typeof raw.cost === "number" && isFinite(raw.cost) ? raw.cost : null,
        source: srcLabel,
        walkIntensity: isMountain ? "high" : (tags.indexOf("咖啡") >= 0 ? "low" : "unknown")
      });
    }

    // 1. 优先接入用户私人收藏与首页真实社区点位
    var realCount = 0;
    try {
      if (typeof P !== "undefined" && Array.isArray(P.favorites)) {
        P.favorites.forEach(function (f) { addCandidate(f, "favorite"); realCount++; });
      }
    } catch (e) { }
    try {
      if (typeof HOME_SPOTS !== "undefined" && Array.isArray(HOME_SPOTS)) {
        HOME_SPOTS.slice(0, 24).forEach(function (h) { addCandidate(h, "home"); realCount++; });
      }
    } catch (e) { }

    // 2. 仅当无真实社区点位（离线冷启）时才使用内置样例兜底，绝不在真实模式下静默混入演示点位
    var usingSampleFallback = false;
    var fallbackSamples = [
      { spotId: "sample_jiangbin", name: "北江江滨栈道（样例）", lng: 113.059, lat: 23.686, tags: ["江景", "摄影", "公园"], stay: 45, cost: 0 },
      { spotId: "sample_cafe", name: "江岸手作咖啡馆（样例）", lng: 113.063, lat: 23.689, tags: ["咖啡", "江景"], stay: 45, cost: 3500 },
      { spotId: "sample_feilai", name: "飞来湖湿地公园（样例）", lng: 113.028, lat: 23.702, tags: ["江景", "公园", "摄影"], stay: 50, cost: 0 },
      { spotId: "sample_bijiashan", name: "笔架山登山步道（样例）", lng: 113.042, lat: 23.736, tags: ["爬山", "摄影"], stay: 80, cost: 7800 },
      { spotId: "sample_oldstreet", name: "老城人文美食街（样例）", lng: 113.052, lat: 23.694, tags: ["美食", "人文"], stay: 40, cost: 4000 }
    ];
    if (realCount < 2) {
      usingSampleFallback = true;
      fallbackSamples.forEach(function (s) { addCandidate(s, "sample"); });
    }

    // 生成冻结通行时间矩阵（不设 45 分钟人为封顶，明确标注为估算值）
    var edges = {};
    var modeSpeedKmH = V3.transportMode === "walk" ? 4.5 : 24;
    var modeBaseMin = V3.transportMode === "walk" ? 2 : 6;
    for (var i = 0; i < spots.length; i++) {
      for (var j = 0; j < spots.length; j++) {
        if (i === j) continue;
        var km = haversineKm(spots[i], spots[j]);
        var mins = Math.max(V3.transportMode === "walk" ? 4 : 8, Math.round((km / modeSpeedKmH) * 60) + modeBaseMin);
        edges[spots[i].spotId + "->" + spots[j].spotId] = {
          mode: V3.transportMode === "walk" ? "estimated_walk" : "estimated_drive",
          minutes: mins,
          meters: Math.round(km * 1000),
          source: "estimated",
          updatedAt: new Date().toISOString()
        };
      }
    }

    // v3.6.1：叠加人工边修正（正式流程的 real 手动路网编辑，估算值被覆盖后标记 manual）
    var overrideCount = 0;
    Object.keys(V3.edgeOverrides || {}).forEach(function (key) {
      var ov = V3.edgeOverrides[key];
      if (!ov || typeof ov.minutes !== "number" || !isFinite(ov.minutes) || ov.minutes <= 0) return;
      if (!edges[key]) return; // 只允许修正当前行程真实存在的有向边
      edges[key] = {
        mode: edges[key].mode,
        minutes: Math.round(ov.minutes),
        source: "manual",
        updatedAt: ov.updatedAt || new Date().toISOString(),
        previousMinutes: edges[key].minutes
      };
      overrideCount++;
    });

    var spotsById = {};
    spots.forEach(function (sp) { spotsById[sp.spotId] = sp; });
    return {
      spots: spots, spotsById: spotsById, edges: edges, meetingSpotId: meetId,
      usingSampleFallback: usingSampleFallback,
      matrixVersion: V3.matrixVersion,
      manualEdgeCount: overrideCount
    };
  }

  function buildMembersFromFacts() {
    var map = {};
    var groupBudgetTotalFen = null;
    V3.members.forEach(function (m) {
      map[m.id] = {
        id: m.id,
        name: m.name || m.id,
        budgetFen: null,
        spentFen: (V3.memberSpentFen && typeof V3.memberSpentFen[m.id] === "number" && isFinite(V3.memberSpentFen[m.id]))
          ? Math.max(0, Math.round(V3.memberSpentFen[m.id]))
          : 0,
        hardExcl: [],
        softExcl: [],
        prefs: [],
        returnByMin: null,
        departLastByMin: null,
        softLowWalk: false
      };
    });
    V3.facts.forEach(function (f) {
      if (f.field === "budgetTotalFen" && typeof f.value === "number" && isFinite(f.value)) {
        groupBudgetTotalFen = groupBudgetTotalFen == null ? f.value : Math.min(groupBudgetTotalFen, f.value);
        return;
      }
      var mb = map[f.member];
      if (!mb) return;
      if (f.field === "excludedTag" && mb.hardExcl.indexOf(f.value) < 0) mb.hardExcl.push(f.value);
      else if (f.field === "softExcludedTag" && mb.softExcl.indexOf(f.value) < 0) mb.softExcl.push(f.value);
      else if (f.field === "preferTag" && mb.prefs.indexOf(f.value) < 0) mb.prefs.push(f.value);
      else if (f.field === "lowWalking" && f.value === true) mb.softLowWalk = true;
      else if (f.field === "returnByMin") mb.returnByMin = mb.returnByMin == null ? f.value : Math.min(mb.returnByMin, f.value);
      else if (f.field === "departLastByMin") mb.departLastByMin = mb.departLastByMin == null ? f.value : Math.min(mb.departLastByMin, f.value);
      else if (f.field === "budgetPerPersonFen") mb.budgetFen = mb.budgetFen == null ? f.value : Math.min(mb.budgetFen, f.value);
    });
    return {
      members: Object.keys(map).map(function (k) { return map[k]; }),
      groupBudgetTotalFen: groupBudgetTotalFen
    };
  }

  function buildSolverCtx() {
    recomputeSpentLedger();
    var snap = buildSpotSnapshot();
    var built = buildMembersFromFacts();
    var sel = E.selectCandidatePool(snap.spots, {
      meetingSpotId: snap.meetingSpotId,
      members: built.members,
      maxCandidates: 8
    });
    var sum = V3.ledgerSummary || E.summarizeExpenseLedger(V3.expenseLedger, getMemberIds());
    var ctx = {
      spotsById: snap.spotsById,
      edges: snap.edges,
      meetingSpotId: snap.meetingSpotId,
      candidateSpotIds: sel.pool.map(function (s) { return s.spotId; }),
      candidatePool: sel.pool,
      usingSampleFallback: snap.usingSampleFallback,
      startMin: V3.startMin,
      returnByMin: V3.earlyReturnByMin,
      returnBufferMin: 5,
      groupBudgetTotalFen: built.groupBudgetTotalFen,
      spentTotalFen: sum.paidNetTotalFen,
      paidBySpotId: sum.paidBySpotId,
      paidByVisitId: sum.paidByVisitId,
      settledByVisitId: sum.settledByVisitId || {},
      plannedVisitIds: Array.isArray(V3.plannedVisitIds) && V3.plannedVisitIds.length ? V3.plannedVisitIds.slice() : undefined,
      visitIdBySpotId: V3.visitIdBySpotId ? JSON.parse(JSON.stringify(V3.visitIdBySpotId)) : {},
      plannedStays: V3.plannedStays && Object.keys(V3.plannedStays).length ? JSON.parse(JSON.stringify(V3.plannedStays)) : undefined,
      appliedDelays: Array.isArray(V3.appliedDelays) && V3.appliedDelays.length ? JSON.parse(JSON.stringify(V3.appliedDelays)) : undefined,
      unverifiedLegacySpentFen: sum.unverifiedLegacySpentFen,
      missingItems: (V3.missing || []).slice(),
      dismissedMissing: (V3.dismissedMissing || []).slice(),
      members: built.members,
      completedStops: JSON.parse(JSON.stringify(V3.completedStops || []))
    };
    // 叠加全部已确认问题答案（单调收紧，绝不丢弃先前轮次答案）
    Object.keys(V3.answeredMap || {}).forEach(function (qid) {
      var ans = V3.answeredMap[qid];
      if (ans && ans.option) {
        ctx = E.applyOptionToCtx(ctx, ans.member, ans.option);
      }
    });
    return ctx;
  }

  function remainingQuestions() {
    return (V3.questions || []).filter(function (q) {
      return q && !V3.answeredMap[q.id] && !V3.skippedIds[q.id];
    });
  }

  /* -------------------------------------------------------------------
   * 解析入口：默认本地规则；仅在用户显式勾选云端授权后调用 /api/lumina/interpret
   * rc2 严格生命周期：防重入、requestId 严格一致校验、28s 超时、改稿/撤权/登出即废弃
   * ------------------------------------------------------------------- */
  function runParse() {
    var inputs = V3.members.map(function (m) { return { member: m.id, text: m.text }; });
    V3.highlightEvidence = null;

    if (!V3.cloudOptIn) {
      cancelActiveRequest();
      applyLocalParse(inputs, "当前使用本地规则解析（未向云端上传任何聊天文本）");
      return Promise.resolve({ mode: "local" });
    }

    // A04：防并发重入与重复扣费
    if (V3.inFlight) {
      V3.cloudNotice = "已有云端 AI 解析请求进行中，请勿重复提交";
      renderV3();
      return Promise.resolve({ skipped: true, reason: "in_flight" });
    }

    var token = readSharedAuthToken();
    var seq = ++V3.requestSeq;
    var rev = V3.inputRevision;
    var requestId = "lumina_" + Date.now() + "_" + seq;
    if (!token) {
      V3.lastTrace = { requestId: requestId, mode: "local_fallback", httpStatus: 0, reason: "no_auth_token" };
      applyLocalParse(inputs, "未检测到社区登录态，请先回首页左上角登录后再使用云端 AI（当前已自动回退本地规则）");
      return Promise.resolve({ mode: "local_fallback", reason: "no_auth_token" });
    }

    V3.inFlight = true;
    V3.aiCallCount += 1;
    V3.cloudNotice = "正在调用云端 AI 语义提取…（requestId: " + requestId + "）";
    renderV3();

    var desensitized = inputs.map(function (x) {
      return {
        member: x.member,
        text: String(x.text || "")
          .replace(/\b1[3-9]\d{9}\b/g, "[已脱敏手机号]")
          .replace(/\b\d{1,3}\.\d{4,}\s*[,，]\s*\d{1,3}\.\d{4,}\b/g, "[已脱敏坐标]")
          .slice(0, 200)
      };
    });
    var reqPayload = {
      requestId: requestId,
      timezone: "Asia/Shanghai",
      timePeriod: V3.timePeriod,
      members: desensitized
    };

    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    V3.activeController = controller;
    // 客户端超时 28000ms，与服务端 25000ms 留 3s 网络冗余
    V3.activeTimer = setTimeout(function () { if (controller) controller.abort(); }, 28000);

    return fetch("https://qymap.pages.dev/api/lumina/interpret", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token
      },
      redirect: "error",
      body: JSON.stringify(reqPayload),
      signal: controller ? controller.signal : undefined
    })
      .then(function (resp) {
        if (V3.activeTimer) { clearTimeout(V3.activeTimer); V3.activeTimer = null; }
        V3.inFlight = false;
        V3.activeController = null;
        if (seq !== V3.requestSeq || rev !== V3.inputRevision || !V3.cloudOptIn || !readSharedAuthToken()) {
          return null;
        }
        if (!resp.ok) {
          return resp.json().catch(function () { return {}; }).then(function (errBody) {
            var err = new Error(errBody.error || ("HTTP " + resp.status));
            err.httpStatus = resp.status;
            throw err;
          });
        }
        return resp.json();
      })
      .then(function (json) {
        if (!json) return { discarded: true };
        if (seq !== V3.requestSeq || rev !== V3.inputRevision || !V3.cloudOptIn || !readSharedAuthToken()) {
          return { discarded: true };
        }
        // A02：严格校验服务端回传的 requestId，禁止接受缺失或 wrongid，禁止本地兜底替换！
        if (typeof json.requestId !== "string" || !json.requestId.trim() || json.requestId !== requestId) {
          var ridErr = new Error("响应 requestId 不匹配（期望 " + requestId + "，收到 " + String(json.requestId) + "）");
          ridErr.httpStatus = 502;
          ridErr.code = "request_id_mismatch";
          throw ridErr;
        }
        var checked = E.validateInterpretPayload(json, desensitized);
        if (!checked.ok || (!checked.data.facts.length && !checked.data.questions.length && !(checked.data.missing && checked.data.missing.length))) {
          throw new Error("云端返回结构未通过证据校验");
        }
        V3.parseSource = "cloud";
        V3.facts = checked.data.facts;
        V3.questions = checked.data.questions;
        V3.missing = checked.data.missing || [];
        V3.dismissedMissing = [];
        V3.conflicts = [];
        V3.lastTrace = {
          requestId: json.requestId,
          mode: "cloud",
          httpStatus: 200,
          model: json.model || null,
          providerResponseId: json.providerResponseId || null,
          rejectedCount: (json.rejectedCount || 0) + (checked.rejectedCount || 0),
          aiCallCount: V3.aiCallCount
        };
        V3.cloudNotice = "已由云端 AI 提取并通过原文证据校验（" + (V3.lastTrace.model || "cloud") + " · " + V3.lastTrace.requestId + "）" +
          (V3.lastTrace.rejectedCount > 0 ? ("，已过滤 " + V3.lastTrace.rejectedCount + " 条无依据项") : "");
        V3.step = "review";
        saveDraft();
        renderV3();
        return { mode: "cloud", trace: V3.lastTrace };
      })
      .catch(function (err) {
        if (V3.activeTimer) { clearTimeout(V3.activeTimer); V3.activeTimer = null; }
        V3.inFlight = false;
        V3.activeController = null;
        if (seq !== V3.requestSeq || rev !== V3.inputRevision || !V3.cloudOptIn) {
          return { discarded: true };
        }
        var st = err && err.httpStatus ? err.httpStatus : 0;
        var isAbort = err && err.name === "AbortError";
        V3.lastTrace = {
          requestId: requestId,
          mode: "local_fallback",
          httpStatus: st,
          code: (err && err.code) || (isAbort ? "timeout" : "error"),
          reason: err && err.message ? err.message : "network_error",
          aiCallCount: V3.aiCallCount
        };
        var hint;
        if (st === 401) hint = "登录态已过期（HTTP 401），请回首页重新登录（已回退本地规则）";
        else if (st === 403) hint = "当前账号无云端 AI 权限（HTTP 403），已回退本地规则";
        else if (st === 404) hint = "云端 AI 接口未找到（HTTP 404），已回退本地规则";
        else if (st === 429) hint = "云端 AI 请求过于频繁（HTTP 429），请稍后再试（已回退本地规则）";
        else if (isAbort) hint = "云端 AI 请求超时（>28s），已回退本地规则";
        else hint = "云端 AI 不可用（" + (err && err.message ? err.message : "网络异常") + "），已自动回退为本地规则解析";
        applyLocalParse(inputs, hint);
        return { mode: "local_fallback", error: V3.lastTrace };
      });
  }

  function applyLocalParse(inputs, notice) {
    var local = E.parseMemberUtterancesLocal(inputs, { timePeriod: V3.timePeriod });
    V3.parseSource = "local";
    V3.facts = local.facts;
    V3.questions = local.questions;
    V3.missing = local.missing || [];
    V3.dismissedMissing = [];
    V3.conflicts = local.conflicts || [];
    V3.cloudNotice = notice;
    V3.step = "review";
    saveDraft();
    renderV3();
  }

  /* v3.6.1-rc2：正式路线签名（含站序、停留、延误、返程与费用，保证仅真实变化才递增 routeRevision） */
  function routeSignature(route) {
    if (!route || !Array.isArray(route.seqIds)) return "none";
    return JSON.stringify([
      route.seqIds,
      route.returnMin,
      route.totalGroupCostFen,
      route.trafficMin,
      route.plannedStays || {},
      route.appliedDelays || []
    ]);
  }

  /* 统一最终校验门禁：生成、确认、开始导航、恢复草稿、提前返回与重排全部共用 */
  function verifyFinalRoute(route) {
    var target = route || V3.finalRoute;
    if (target && Array.isArray(target.seqIds) && target.seqIds.length) {
      ensureVisitIdsForSeq(target.seqIds);
    }
    V3.finalCtx = buildSolverCtx();
    if (!target || !Array.isArray(target.seqIds) || !target.seqIds.length) {
      V3.routeStale = true;
      return { ok: false, status: "empty", reason: "当前无可执行的正式路线" };
    }
    var check = E.evaluateTripCandidate(target.seqIds, V3.finalCtx, {
      plannedStays: V3.plannedStays && Object.keys(V3.plannedStays).length ? V3.plannedStays : (target.plannedStays || undefined),
      appliedDelays: V3.appliedDelays && V3.appliedDelays.length ? V3.appliedDelays : (target.appliedDelays || undefined),
      plannedVisitIds: V3.plannedVisitIds
    });
    if (check && check.status === "feasible") {
      // v3.6.1：只有正式路线内容真实变化才递增 routeRevision（重复校验/重复点击不重复计版本）
      var sig = routeSignature(check);
      if (sig !== routeSignature(V3.finalRoute)) {
        V3.routeRevision += 1;
      }
      V3.finalRoute = check;
      V3.routeStale = false;
      return { ok: true, status: "feasible", route: check, routeRevision: V3.routeRevision };
    }
    V3.routeStale = true;
    return {
      ok: false,
      status: check ? check.status : "infeasible",
      reason: check && check.reason ? check.reason : "当前路线已不满足最新约束"
    };
  }

  /* 进入「只问一句」多轮决策循环（全局联合求解 + 关键缺失阻断） */
  function evaluateDecisionLoop() {
    var ctx = buildSolverCtx();
    var rem = remainingQuestions();
    V3.finalCtx = ctx;
    V3.decision = E.rankClarificationQuestions(ctx, rem, { minStops: 2, maxStops: 3 });
    V3.activeBranch = "A";
    V3.fightResult = null;
    if (V3.decision.status === "needs_missing_info" || V3.decision.status === "search_limit_exceeded") {
      V3.finalRoute = null;
      V3.routeStale = true;
      V3.step = "decide";
    } else if (V3.decision.shouldAsk && V3.decision.topQuestion) {
      V3.finalRoute = V3.decision.topQuestion.branchAPreview || V3.decision.topQuestion.branchBPreview || null;
      V3.routeStale = true;
      V3.step = "decide";
    } else if (V3.decision.status === "no_interruption_needed" || V3.decision.status === "ready") {
      var hasSkipped = Object.keys(V3.skippedIds || {}).length > 0;
      if (hasSkipped && !V3.decision.commonBestRoute) {
        V3.finalRoute = null;
        V3.routeStale = true;
        V3.step = "decide";
      } else {
        V3.finalRoute = V3.decision.commonBestRoute || null;
        if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
        V3.step = "result";
      }
    } else {
      V3.finalRoute = null;
      V3.routeStale = true;
      V3.step = "decide";
    }
    saveDraft();
    renderV3();
  }

  function runClarify() {
    V3.answeredMap = {};
    V3.skippedIds = {};
    V3.selectedAnswer = null;
    V3.completedStops = [];
    V3.plannedVisitIds = [];
    V3.visitIdBySpotId = {};
    V3.plannedStays = {};
    V3.appliedDelays = [];
    V3.adoptedProposalIds = {};
    V3.earlyReturnByMin = null;
    V3.routeStale = false;
    V3.pendingCompleteStopIdx = null;
    V3.expenseLedger = E.createEmptyLedger(V3.tripId);
    recomputeSpentLedger();
    V3.history = [];
    evaluateDecisionLoop();
  }

  function setStartMin(min) {
    if (typeof min !== "number" || !isFinite(min)) return;
    V3.startMin = Math.round(min);
    if (V3.step === "decide" || V3.step === "result") {
      evaluateDecisionLoop();
    } else {
      saveDraft();
      renderV3();
    }
  }

  function pushHistory(label) {
    V3.history.push({
      label: label,
      step: V3.step,
      earlyReturnByMin: V3.earlyReturnByMin,
      answeredMap: JSON.parse(JSON.stringify(V3.answeredMap || {})),
      skippedIds: JSON.parse(JSON.stringify(V3.skippedIds || {})),
      dismissedMissing: (V3.dismissedMissing || []).slice(),
      selectedAnswer: V3.selectedAnswer ? JSON.parse(JSON.stringify(V3.selectedAnswer)) : null,
      finalRoute: V3.finalRoute ? JSON.parse(JSON.stringify(V3.finalRoute)) : null,
      finalCtx: V3.finalCtx ? JSON.parse(JSON.stringify(V3.finalCtx)) : null,
      completedStops: JSON.parse(JSON.stringify(V3.completedStops || []))
    });
  }

  function chooseOption(optIdx) {
    if (!V3.decision || !V3.decision.topQuestion) return;
    var q = V3.decision.topQuestion;
    var chosen = q.options[optIdx];
    pushHistory("回答 " + q.member + "：" + chosen.label);
    V3.answeredMap[q.id] = { questionId: q.id, member: q.member, optionIdx: optIdx, option: chosen };
    delete V3.skippedIds[q.id];
    V3.selectedAnswer = { questionId: q.id, optionIdx: optIdx, label: q.member + " · " + chosen.label };
    evaluateDecisionLoop();
  }

  function changeAnswer(qid, optIdx) {
    var q = (V3.questions || []).filter(function (x) { return x && x.id === qid; })[0];
    if (!q || !q.options[optIdx]) return;
    pushHistory("改答 " + q.member + "：" + q.options[optIdx].label);
    V3.answeredMap[q.id] = { questionId: q.id, member: q.member, optionIdx: optIdx, option: q.options[optIdx] };
    delete V3.skippedIds[q.id];
    V3.routeStale = true;
    V3.selectedAnswer = { questionId: q.id, optionIdx: optIdx, label: q.member + " · " + q.options[optIdx].label };
    evaluateDecisionLoop();
  }

  function skipQuestion() {
    if (!V3.decision) return;
    if (V3.decision.topQuestion) {
      var q = V3.decision.topQuestion;
      pushHistory("跳过 " + q.id);
      V3.skippedIds[q.id] = true;
      if (!V3.decision.commonBestRoute) {
        V3.selectedAnswer = { questionId: "skipped_blocked", label: "跳过「" + q.id + "」后无跨情景共同路线，暂不放行正式行程" };
        V3.finalRoute = null;
        V3.routeStale = true;
        V3.step = "decide";
        saveDraft();
        renderV3();
        return;
      }
      V3.selectedAnswer = { questionId: "skipped", label: "暂不确定（采用跨情景共同路线，含未确认条件）" };
      if (remainingQuestions().length > 0) {
        evaluateDecisionLoop();
        return;
      }
      V3.finalRoute = V3.decision.commonBestRoute;
      verifyFinalRoute(V3.finalRoute);
      V3.step = "result";
      saveDraft();
      renderV3();
      return;
    }
    V3.finalRoute = V3.decision.commonBestRoute || null;
    if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
    V3.step = V3.finalRoute ? "result" : "decide";
    saveDraft();
    renderV3();
  }

  function dismissMissingItem(text) {
    var t = String(text || "").trim();
    if (!t) return;
    pushHistory("确认忽略缺失项：" + t);
    if (V3.dismissedMissing.indexOf(t) < 0) V3.dismissedMissing.push(t);
    V3.inputRevision += 1;
    evaluateDecisionLoop();
  }

  function supplementGroupBudgetYuan(yuanVal) {
    var parsed = E.parseYuanToFenStrict(yuanVal);
    if (!parsed.ok) return;
    pushHistory("补充全组总预算 " + E.fen2yuan(parsed.fen));
    V3.facts.push({
      member: V3.members[0] ? V3.members[0].id : "A",
      field: "budgetTotalFen",
      value: parsed.fen,
      kind: "hard",
      evidence: "手动补充总预算"
    });
    V3.parseSource = "manual";
    V3.inputRevision += 1;
    (V3.missing || []).forEach(function (m) {
      if (/预算|费用|花|钱|元|budget/i.test(String(m)) && V3.dismissedMissing.indexOf(String(m)) < 0) {
        V3.dismissedMissing.push(String(m));
      }
    });
    evaluateDecisionLoop();
  }

  function updateFactValue(factIdx, newVal) {
    var f = V3.facts[factIdx];
    if (!f) return { ok: false, error: "条件不存在" };
    if (f.field === "budgetTotalFen" || f.field === "budgetPerPersonFen") {
      var pAmt = E.parseYuanToFenStrict(newVal);
      if (!pAmt.ok) return { ok: false, error: pAmt.error };
      f.value = pAmt.fen;
    } else if (f.field === "returnByMin" || f.field === "departLastByMin" || f.field === "startMin") {
      var mins = typeof newVal === "string" && /^\d{1,2}:\d{2}$/.test(newVal.trim())
        ? (parseInt(newVal.split(":")[0], 10) * 60 + parseInt(newVal.split(":")[1], 10))
        : Number(newVal);
      if (!isFinite(mins) || !Number.isInteger(mins) || mins < 0 || mins > 1439) {
        return { ok: false, error: "时间格式无效（应为 HH:MM）" };
      }
      f.value = mins;
    } else {
      return { ok: false, error: "该字段不支持数值修改" };
    }
    V3.parseSource = "manual";
    V3.inputRevision += 1;
    V3.routeStale = true;
    saveDraft();
    renderV3();
    return { ok: true, fact: f };
  }

  function triggerFight(memberId, prefTag) {
    if (!V3.finalCtx || !V3.finalRoute) return;
    var res = E.fightForMemberPref(V3.finalCtx, memberId, prefTag, V3.finalRoute, { minStops: 2, maxStops: 3 });
    V3.fightResult = { memberId: memberId, prefTag: prefTag, res: res };
    renderV3();
  }

  function adoptFightRoute() {
    if (!V3.fightResult || !V3.fightResult.res || !V3.fightResult.res.candidateRoute) return;
    pushHistory("替 " + V3.fightResult.memberId + " 争取「" + V3.fightResult.prefTag + "」");
    V3.finalRoute = V3.fightResult.res.candidateRoute;
    V3.fightResult = null;
    verifyFinalRoute(V3.finalRoute);
    saveDraft();
    renderV3();
  }

  /* -------------------------------------------------------------------
   * rc2 独立费用账本交互（L01–L05）：稳定 visitId、原子落盘、失败完整回滚、取消完成绝不自动退款
   * ------------------------------------------------------------------- */
  function recordPayment(params) {
    V3.ledgerError = "";
    var snap = snapshotPersistableState();
    var p = Object.assign({}, params || {});
    if (!p.visitId && p.spotId) {
      var sid = String(p.spotId);
      V3.visitIdBySpotId = V3.visitIdBySpotId || {};
      if (!V3.visitIdBySpotId[sid]) {
        V3.visitIdBySpotId[sid] = "v_" + V3.tripId + "_" + sid + "_" + (++V3.visitSeq);
      }
      p.visitId = V3.visitIdBySpotId[sid];
    }
    var res = E.addLedgerPayment(V3.expenseLedger, p, getMemberIds());
    if (!res.ok) {
      restorePersistableState(snap);
      V3.ledgerError = res.error;
      renderV3();
      return res;
    }
    if (!res.idempotent) V3.ledgerRevision += 1;
    recomputeSpentLedger();
    if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
    try {
      saveDraft(true);
    } catch (err) {
      restorePersistableState(snap);
      V3.ledgerError = "保存支付记录失败，已回退到上一次一致状态";
      renderV3();
      return { ok: false, error: "storage_failed" };
    }
    renderV3();
    return res;
  }

  function recordRefund(params) {
    V3.ledgerError = "";
    var snap = snapshotPersistableState();
    var res = E.addLedgerRefund(V3.expenseLedger, params, getMemberIds());
    if (!res.ok) {
      restorePersistableState(snap);
      V3.ledgerError = res.error;
      renderV3();
      return res;
    }
    if (!res.idempotent) V3.ledgerRevision += 1;
    recomputeSpentLedger();
    if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
    try {
      saveDraft(true);
    } catch (err) {
      restorePersistableState(snap);
      V3.ledgerError = "保存退款记录失败，已回退到上一次一致状态";
      renderV3();
      return { ok: false, error: "storage_failed" };
    }
    renderV3();
    return res;
  }

  function correctPayment(params) {
    V3.ledgerError = "";
    var snap = snapshotPersistableState();
    var res = E.correctLedgerPayment(V3.expenseLedger, params, getMemberIds());
    if (!res.ok) {
      restorePersistableState(snap);
      V3.ledgerError = res.error;
      renderV3();
      return res;
    }
    V3.ledgerRevision += 1;
    recomputeSpentLedger();
    if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
    try {
      saveDraft(true);
    } catch (err) {
      restorePersistableState(snap);
      V3.ledgerError = "保存更正记录失败，已回退到上一次一致状态";
      renderV3();
      return { ok: false, error: "storage_failed" };
    }
    renderV3();
    return res;
  }

  function resolveLegacySpent(action, confirmedFen) {
    if (!V3.expenseLedger) return { ok: false };
    var snap = snapshotPersistableState();
    if (action === "clear") {
      V3.expenseLedger.unverifiedLegacySpentFen = null;
    } else if (action === "confirm") {
      var amt = typeof confirmedFen === "number" ? Math.round(confirmedFen) : (V3.expenseLedger.unverifiedLegacySpentFen || 0);
      if (amt > 0) {
        var r = E.addLedgerPayment(V3.expenseLedger, {
          paymentId: "legacy_confirm_" + V3.tripId,
          spotName: "历史已花确认",
          amountFen: amt,
          payerId: getMemberIds()[0] || "A"
        }, getMemberIds());
        if (!r.ok) { restorePersistableState(snap); return r; }
      }
      V3.expenseLedger.unverifiedLegacySpentFen = null;
    }
    V3.ledgerRevision += 1;
    recomputeSpentLedger();
    if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
    try { saveDraft(true); } catch (e) {
      restorePersistableState(snap);
      return { ok: false, error: "storage_failed" };
    }
    renderV3();
    return { ok: true };
  }

  function markStopComplete(stopIdx, paymentState, paymentOpts) {
    if (!V3.finalRoute || !V3.finalRoute.timeline[stopIdx] || !V3.finalCtx) return { ok: false, error: "站点不存在" };
    var st = V3.finalRoute.timeline[stopIdx];
    var sp = V3.finalCtx.spotsById[st.spotId] || {};
    var n = Math.max(1, (V3.finalCtx.members || V3.members || []).length);
    var perPerson = (typeof sp.costMaxFen === "number" && isFinite(sp.costMaxFen))
      ? Math.round(sp.costMaxFen)
      : ((typeof sp.costFen === "number" && isFinite(sp.costFen)) ? Math.round(sp.costFen) : null);
    var shared = (typeof sp.sharedCostFen === "number" && isFinite(sp.sharedCostFen) && sp.sharedCostFen > 0)
      ? Math.round(sp.sharedCostFen)
      : 0;
    var estTotal = perPerson !== null ? (perPerson * n + shared) : null;

    var mode = paymentState || "paid";
    var opts = paymentOpts || {};
    var snap = snapshotPersistableState();

    // L01 关键修复：复用该站点稳定的 visitId（取消完成后再次确认不再新建 visitId，绝不重复扣款）
    V3.visitIdBySpotId = V3.visitIdBySpotId || {};
    var visitId = st.visitId
      || (Array.isArray(V3.plannedVisitIds) && V3.plannedVisitIds[stopIdx])
      || V3.visitIdBySpotId[st.spotId]
      || ("v_" + V3.tripId + "_" + st.spotId + "_" + (++V3.visitSeq));
    V3.visitIdBySpotId[st.spotId] = visitId;
    if (Array.isArray(V3.plannedVisitIds)) V3.plannedVisitIds[stopIdx] = visitId;
    st.visitId = visitId;

    pushHistory("标记第 " + (stopIdx + 1) + " 站已完成（" + mode + "）");

    // 按 visitId 去重更新 completedStops
    var existingDoneIdx = -1;
    for (var ci = 0; ci < V3.completedStops.length; ci++) {
      if (V3.completedStops[ci].visitId === visitId) { existingDoneIdx = ci; break; }
    }
    var doneRecord = {
      visitId: visitId,
      spotId: st.spotId,
      name: st.name,
      arriveMin: st.arriveMin,
      departMin: st.departMin,
      paymentState: mode,
      confirmedSettled: opts.settlementMode === "settled" || opts.confirmedSettled === true,
      estimatedTotalFen: estTotal
    };
    if (existingDoneIdx >= 0) V3.completedStops[existingDoneIdx] = doneRecord;
    else V3.completedStops.push(doneRecord);
    V3.pendingCompleteStopIdx = null;
    V3.progressRevision += 1;

    var paymentTx = null;
    if (mode === "paid") {
      // 检查该 visitId 是否已有实付记录：默认复用已有实付（避免取消完成后再确认变成 210 元）
      var curSum = E.summarizeExpenseLedger(V3.expenseLedger, getMemberIds());
      var existingPaidForVisit = (curSum.paidByVisitId && curSum.paidByVisitId[visitId]) ? curSum.paidByVisitId[visitId] : 0;
      if (existingPaidForVisit > 0 && !opts.allowAdditionalPayment && !opts.paymentId) {
        paymentTx = (V3.expenseLedger.transactions || []).filter(function (t) {
          return t.type === "payment" && t.visitId === visitId;
        })[0] || null;
      } else {
        var amt = (typeof opts.amountFen === "number" && isFinite(opts.amountFen)) ? opts.amountFen : (estTotal != null ? estTotal : 0);
        var payRes = E.addLedgerPayment(V3.expenseLedger, {
          paymentId: opts.paymentId || ("pay_" + visitId),
          visitId: visitId,
          spotId: st.spotId,
          spotName: st.name,
          amountFen: amt,
          payerId: opts.payerId || getMemberIds()[0] || "A",
          shares: opts.shares,
          settlementMode: opts.settlementMode || (opts.confirmedSettled ? "settled" : "still_owed")
        }, getMemberIds());
        if (!payRes.ok) {
          restorePersistableState(snap);
          V3.ledgerError = payRes.error;
          renderV3();
          return payRes;
        }
        if (!payRes.idempotent) V3.ledgerRevision += 1;
        paymentTx = payRes.tx;
      }
    }

    recomputeSpentLedger();
    verifyFinalRoute(V3.finalRoute);
    try {
      saveDraft(true);
    } catch (err) {
      restorePersistableState(snap);
      V3.ledgerError = "保存完成状态与账本失败，已完整回滚";
      renderV3();
      return { ok: false, error: "storage_failed" };
    }
    renderV3();
    return { ok: true, visitId: visitId, payment: paymentTx };
  }

  function unmarkStopComplete(visitId) {
    if (!V3.completedStops.length) return { ok: false, error: "无已完成站点" };
    var idx = 0;
    if (visitId) {
      idx = -1;
      for (var i = 0; i < V3.completedStops.length; i++) {
        if (V3.completedStops[i].visitId === visitId) { idx = i; break; }
      }
      if (idx < 0) return { ok: false, error: "未找到对应访问记录" };
    }
    var snap = snapshotPersistableState();
    pushHistory("取消站点已完成标记（保留真实支付账本）");
    var removedStop = V3.completedStops.splice(idx, 1)[0];
    V3.progressRevision += 1;
    // B01 #2：取消完成绝不自动退款或删除 expenseLedger 中的真实交易！
    // 若该次访问从未产生任何支付记录，则释放其 visitId，使后续新访问生成新 visitId（兼容 B03-6）；
    // 若该次访问已存在真实支付记录，则保留其稳定 visitId，再次确认同一站时自动复用已有支付绝不重复扣款（L01）！
    if (removedStop && removedStop.visitId) {
      var hasTx = (V3.expenseLedger && Array.isArray(V3.expenseLedger.transactions))
        ? V3.expenseLedger.transactions.some(function (t) { return t.visitId === removedStop.visitId; })
        : false;
      if (!hasTx) {
        if (V3.visitIdBySpotId && V3.visitIdBySpotId[removedStop.spotId] === removedStop.visitId) {
          delete V3.visitIdBySpotId[removedStop.spotId];
        }
        if (Array.isArray(V3.plannedVisitIds)) {
          V3.plannedVisitIds = V3.plannedVisitIds.map(function (vid) { return vid === removedStop.visitId ? null : vid; });
        }
        if (V3.finalRoute && Array.isArray(V3.finalRoute.timeline)) {
          V3.finalRoute.timeline.forEach(function (tl) {
            if (tl && tl.visitId === removedStop.visitId) tl.visitId = null;
          });
        }
      }
    }
    recomputeSpentLedger();
    if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
    try {
      saveDraft(true);
    } catch (err) {
      restorePersistableState(snap);
      return { ok: false, error: "storage_failed" };
    }
    renderV3();
    return { ok: true };
  }

  function unmarkFirstStopDone() {
    return unmarkStopComplete(null);
  }

  function toggleFirstStopDone(paymentState, paymentOpts) {
    if (!V3.finalRoute || !V3.finalRoute.timeline.length || !V3.finalCtx) return;
    if (V3.completedStops.length > 0) {
      unmarkFirstStopDone();
      return;
    }
    markStopComplete(0, paymentState || "paid", paymentOpts);
  }

  function triggerEarlyReturn30() {
    if (!V3.finalCtx || !V3.finalRoute) return;
    pushHistory("临时提前 30 分钟返程");
    recomputeSpentLedger();
    var completed = JSON.parse(JSON.stringify(V3.completedStops || []));
    var newReturn = V3.finalRoute.returnMin - 30;
    V3.earlyReturnByMin = newReturn;
    V3.finalCtx = buildSolverCtx();
    var rep = E.replanRoute(V3.finalCtx, V3.finalRoute, {
      returnByMin: newReturn,
      completedStops: completed,
      spentTotalFen: V3.spentTotalFen
    }, { minStops: Math.max(1, completed.length), maxStops: 3 });
    if (rep.ok && rep.route) {
      V3.finalRoute = rep.route;
      V3.routeStale = false;
      verifyFinalRoute(V3.finalRoute);
      if (typeof toast === "function") toast("已保留已完成站与已付账本并重排（新最晚返程 " + E.min2hm(newReturn) + "）");
    } else {
      // B02：重排失败保留已付账本与新约束，旧行程标为过期（禁止直接导航）
      V3.routeStale = true;
      if (typeof toast === "function") toast("提前 30 分钟后无可行路线（已保留已付账本与新时间约束）：" + (rep.reason || ""));
    }
    saveDraft();
    renderV3();
  }

  function undoLastStep() {
    if (!V3.history.length) return;
    var prev = V3.history.pop();
    V3.answeredMap = prev.answeredMap || {};
    V3.skippedIds = prev.skippedIds || {};
    V3.dismissedMissing = prev.dismissedMissing || [];
    V3.earlyReturnByMin = (typeof prev.earlyReturnByMin === "number") ? prev.earlyReturnByMin : null;
    V3.selectedAnswer = prev.selectedAnswer;
    V3.finalRoute = prev.finalRoute;
    V3.completedStops = prev.completedStops || [];
    // B01 #2：撤销操作绝不自动删除或退款 expenseLedger 中的真实交易！
    recomputeSpentLedger();
    V3.fightResult = null;
    if (prev.step === "decide") {
      evaluateDecisionLoop();
    } else {
      V3.step = prev.step || "result";
      if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
      saveDraft();
      renderV3();
    }
    if (typeof toast === "function") toast("已撤销：" + prev.label);
  }

  function projectToMainMap(route) {
    var gate = verifyFinalRoute(route || V3.finalRoute);
    if (!gate.ok) {
      if (typeof toast === "function") toast("路线未通过最终校验，禁止开始导航：" + gate.reason);
      renderV3();
      return false;
    }
    var okRoute = gate.route;
    var spotsById = V3.finalCtx.spotsById;
    var meet = spotsById[V3.finalCtx.meetingSpotId];
    var stations = [];
    if (meet) {
      stations.push({ spotId: meet.spotId, name: meet.name, lng: meet.lng, lat: meet.lat, isMeet: true });
    }
    okRoute.timeline.forEach(function (st) {
      var sp = spotsById[st.spotId];
      if (sp) {
        stations.push({
          spotId: sp.spotId,
          name: sp.name,
          lng: sp.lng,
          lat: sp.lat,
          arrive: E.min2hm(st.arriveMin),
          depart: E.min2hm(st.departMin)
        });
      }
    });
    var payload = JSON.stringify({
      title: V3.tripTitle || "Lumina 同行方案",
      mode: V3.transportMode || "drive",
      tripId: V3.tripId,
      routeRevision: V3.routeRevision,
      completedCount: (V3.completedStops || []).length,
      stations: stations
    });
    try {
      if (window.Android && typeof window.Android.openRouteOnMap === "function") {
        notifyNativeChromeHidden(false);
        window.Android.openRouteOnMap(payload);
        return true;
      } else if (typeof toast === "function") {
        toast("请在 Android App 内使用投屏到实时地图");
      }
    } catch (e) { }
    return false;
  }

  function shareDesensitized() {
    if (!V3.finalRoute || !V3.finalCtx) return;
    var lines = ["【Lumina v3「只问一句」出行方案】"];
    V3.finalRoute.timeline.forEach(function (st, idx) {
      lines.push((idx + 1) + ". " + st.name + "（" + E.min2hm(st.arriveMin) + "–" + E.min2hm(st.departMin) + "）");
    });
    lines.push("预计返回集合点：" + E.min2hm(V3.finalRoute.returnMin));
    lines.push("人均费用上限：" + (V3.finalRoute.costFen != null ? E.fen2yuan(V3.finalRoute.costFen) : "待核实"));
    var text = lines.join("\n");
    try {
      if (window.Android && typeof window.Android.shareText === "function") {
        window.Android.shareText("Lumina 出行方案", text);
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(text);
      }
    } catch (e) { }
  }

  /* -------------------------------------------------------------------
   * 双方案 A/B 同视野地图画布（共用站实心，分支特有站标 A / B）
   * ------------------------------------------------------------------- */
  function drawCompareCanvas(canvas, routeA, routeB, activeBranch, ctx) {
    if (!canvas || !ctx) return;
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth || 320;
    var h = 190;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    var g = canvas.getContext("2d");
    g.scale(dpr, dpr);

    // 背景：暖石灰纸（与全局设计系统一致）
    g.fillStyle = "#f6f5f0";
    g.fillRect(0, 0, w, h);

    var spotsById = ctx.spotsById;
    var allPts = [];
    var meet = spotsById[ctx.meetingSpotId];
    if (meet) allPts.push(meet);
    var setA = {}, setB = {};
    (routeA ? routeA.seqIds : []).forEach(function (id) { setA[id] = true; if (spotsById[id]) allPts.push(spotsById[id]); });
    (routeB ? routeB.seqIds : []).forEach(function (id) { setB[id] = true; if (spotsById[id]) allPts.push(spotsById[id]); });
    if (!allPts.length) return;

    // 锁定 A/B 共同视野包围盒，切换分支不跳动
    var minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
    allPts.forEach(function (p) {
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
    });
    var padX = 36, padY = 28;
    var spanLng = Math.max(0.01, maxLng - minLng);
    var spanLat = Math.max(0.01, maxLat - minLat);
    function proj(p) {
      return {
        x: padX + ((p.lng - minLng) / spanLng) * (w - padX * 2),
        y: h - padY - ((p.lat - minLat) / spanLat) * (h - padY * 2)
      };
    }

    function drawLine(route, color, dashed) {
      if (!route || !meet) return;
      g.save();
      g.beginPath();
      if (dashed) g.setLineDash([5, 4]);
      g.strokeStyle = color;
      g.lineWidth = dashed ? 2 : 3.2;
      var p0 = proj(meet);
      g.moveTo(p0.x, p0.y);
      route.seqIds.forEach(function (id) {
        var sp = spotsById[id];
        if (!sp) return;
        var pt = proj(sp);
        g.lineTo(pt.x, pt.y);
      });
      g.lineTo(p0.x, p0.y);
      g.stroke();
      g.restore();
    }

    // 方案 A：北江松青 #1b5e55；方案 B：清远赤陶 #c65d3b
    if (activeBranch === "A") {
      drawLine(routeB, "rgba(198,93,59,0.42)", true);
      drawLine(routeA, "#1b5e55", false);
    } else {
      drawLine(routeA, "rgba(27,94,85,0.38)", true);
      drawLine(routeB, "#c65d3b", false);
    }

    if (meet) {
      var mp = proj(meet);
      g.fillStyle = "#18201e";
      g.beginPath();
      g.arc(mp.x, mp.y, 6.5, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#18201e";
      g.font = "bold 11px sans-serif";
      g.fillText("集合点", mp.x + 9, mp.y + 4);
    }

    var drawn = {};
    allPts.forEach(function (sp) {
      if (sp.spotId === ctx.meetingSpotId || drawn[sp.spotId]) return;
      drawn[sp.spotId] = true;
      var inA = Boolean(setA[sp.spotId]);
      var inB = Boolean(setB[sp.spotId]);
      var pt = proj(sp);
      g.beginPath();
      g.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
      g.fillStyle = (inA && inB) ? "#18201e" : (inA ? "#1b5e55" : "#c65d3b");
      g.fill();
      g.fillStyle = "#faf9f5";
      g.font = "bold 10px sans-serif";
      g.textAlign = "center";
      g.fillText(inA && inB ? "共" : (inA ? "A" : "B"), pt.x, pt.y + 3.5);
      g.textAlign = "left";
      g.fillStyle = "#18201e";
      g.font = "11px sans-serif";
      g.fillText(sp.name.slice(0, 8), pt.x + 12, pt.y + 4);
    });
  }

  /* -------------------------------------------------------------------
   * 渲染主面板（挂载到 #v3Root 浮层，退出即无缝回到原 v2.4 Lumina）
   * ------------------------------------------------------------------- */
  function formatFactNatural(f) {
    if (!f) return "";
    if (f.field === "returnByMin") return "最晚 " + E.min2hm(f.value) + " 回到集合点";
    if (f.field === "departLastByMin") return "最晚 " + E.min2hm(f.value) + " 离开最后一站";
    if (f.field === "startMin") return E.min2hm(f.value) + " 出发";
    if (f.field === "budgetTotalFen") return "全队预算 " + (f.value / 100).toFixed(f.value % 100 === 0 ? 0 : 2) + " 元";
    if (f.field === "budgetPerPersonFen") return "成员 " + esc(f.member) + " 个人预算 " + (f.value / 100).toFixed(f.value % 100 === 0 ? 0 : 2) + " 元";
    if (f.field === "excludedTag") return "严格不去「" + esc(f.value) + "」";
    if (f.field === "softExcludedTag") return "尽量避开「" + esc(f.value) + "」";
    if (f.field === "preferTag") return "希望包含「" + esc(f.value) + "」";
    if (f.field === "lowWalking") return f.value ? "尽量少走路" : "步行不限";
    return esc(f.field) + " = " + esc(f.value);
  }

  function ensureOverlay() {
    var root = document.getElementById("v3Root");
    if (root) return root;
    var style = document.createElement("style");
    style.textContent = [
      "#v3Root{--v3-bg:#f6f5f0;--v3-surface:#ffffff;--v3-surface2:#efece4;--v3-brand:#1b5e55;--v3-accent:#c65d3b;--v3-ink:#18201e;--v3-mute:#6b7874;--v3-line:rgba(24,32,30,.10);position:fixed;inset:0;z-index:990;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:calc(12px + var(--qy-safe-top,0px)) 16px calc(44px + var(--qy-safe-bottom,0px));background:var(--v3-bg);color:var(--v3-ink);font-variant-numeric:tabular-nums}",
      "html[data-qy-dark='1'] #v3Root{--v3-bg:#101615;--v3-surface:#182120;--v3-surface2:#202b29;--v3-brand:#4fb3a4;--v3-accent:#e0815f;--v3-ink:#eef2f0;--v3-mute:#8c9b97;--v3-line:rgba(238,242,240,.11)}",
      "#v3Root[hidden]{display:none!important}",
      ".v3-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}",
      ".v3-head-title{font-family:'Noto Serif SC','Songti SC',serif;font-size:19px;font-weight:700;color:var(--v3-ink);line-height:1.25}",
      ".v3-head-sub{font-size:12px;color:var(--v3-mute);margin-top:2px}",
      ".v3-steps{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:0 0 12px}",
      ".v3-step{padding:6px 4px;border-radius:10px;text-align:center;font-size:11.5px;font-weight:600;color:var(--v3-mute);background:var(--v3-surface2);border:1px solid transparent}",
      ".v3-step.on{background:var(--v3-brand);color:#faf9f5}",
      "html[data-qy-dark='1'] .v3-step.on{color:#0e1716}",
      ".v3-card{background:var(--v3-surface);border:1px solid var(--v3-line);border-radius:18px;padding:16px;margin-bottom:12px;box-shadow:0 2px 10px rgba(24,32,30,.05)}",
      ".v3-badge{display:inline-block;padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:600;background:rgba(27,94,85,.10);color:var(--v3-brand)}",
      ".v3-badge.hard{background:rgba(192,57,43,.10);color:#b03024}",
      ".v3-badge.soft{background:rgba(198,93,59,.12);color:#a64b2c}",
      ".v3-badge.ok{background:rgba(35,122,87,.12);color:#1d6b4b}",
      ".v3-input{width:100%;box-sizing:border-box;border:1px solid var(--v3-line);border-radius:12px;padding:11px 12px;font-size:14px;min-height:46px;background:var(--v3-surface);color:var(--v3-ink);margin-top:4px}",
      ".v3-input:focus{outline:none;border-color:var(--v3-brand);box-shadow:0 0 0 3px rgba(27,94,85,.10)}",
      ".v3-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
      ".v3-btn{border:1px solid var(--v3-line);border-radius:12px;padding:11px 14px;min-height:46px;font-size:13.5px;font-weight:600;cursor:pointer;background:var(--v3-surface);color:var(--v3-ink);line-height:1.35;text-align:center;word-break:break-word;transition:transform .14s ease,opacity .14s ease}",
      ".v3-btn:active{transform:scale(.975);opacity:.88}",
      ".v3-btn.sm{padding:7px 11px;min-height:36px;font-size:12px}",
      ".v3-btn.primary{background:var(--v3-brand);color:#faf9f5;border-color:transparent}",
      "html[data-qy-dark='1'] .v3-btn.primary{color:#0e1716}",
      ".v3-btn.teal{background:var(--v3-accent);color:#faf9f5;border-color:transparent}",
      ".v3-btn.warn{background:rgba(198,93,59,.10);color:var(--v3-accent);border-color:rgba(198,93,59,.24)}",
      ".v3-btn:disabled{opacity:.44;cursor:not-allowed}",
      ".v3-hl{background:rgba(235,192,139,.45);padding:0 3px;border-radius:4px;color:var(--v3-ink)}",
      ".v3-opt-btn{width:100%;text-align:left;padding:13px 14px;min-height:52px;border-radius:14px;border:1.5px solid var(--v3-line);background:var(--v3-surface);color:var(--v3-ink);font-size:14px;font-weight:600;line-height:1.45;margin-bottom:8px;cursor:pointer}",
      ".v3-opt-btn.primary-opt{border-color:var(--v3-brand);background:rgba(27,94,85,.07)}",
      ".v3-metrics{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;background:#143833;color:#f6f5f0;border-radius:15px;padding:13px 14px;font-size:12.5px}",
      ".v3-diag{margin:10px 0 0;font-size:11.5px;color:var(--v3-mute);background:var(--v3-surface2);border-radius:10px;padding:8px 10px}",
      ".v3-diag summary{cursor:pointer;font-weight:600;color:var(--v3-mute)}"
    ].join("");
    document.head.appendChild(style);
    root = document.createElement("div");
    root.id = "v3Root";
    root.hidden = true;
    document.body.appendChild(root);
    return root;
  }

  function renderMemberTextWithHighlight(m) {
    var txt = esc(m.text);
    if (V3.highlightEvidence && V3.highlightEvidence.member === m.id && V3.highlightEvidence.evidence) {
      var ev = esc(V3.highlightEvidence.evidence);
      txt = txt.replace(ev, '<mark class="v3-hl">' + ev + "</mark>");
    }
    return txt;
  }

  function renderStartTimePills() {
    var opts = [
      { min: 810, label: "13:30" },
      { min: 825, label: "13:45" },
      { min: 840, label: "14:00" }
    ];
    return '<div class="v3-row" style="margin:6px 0 8px;gap:6px"><span style="font-size:12px;color:#334155;font-weight:600">出发时间：</span>' +
      opts.map(function (o) {
        return '<button class="v3-btn sm v3-start-pill ' + (V3.startMin === o.min ? "primary" : "") + '" data-min="' + o.min + '">' + o.label + '</button>';
      }).join("") + '</div>';
  }

  function renderDiagnosticDrawer() {
    if (!V3.lastTrace) return "";
    // 仅在开发者模式开启时展示调试信息，正式软件界面保持纯净
    var devOn = false;
    try { devOn = Boolean(window.Lumina36Boot && window.Lumina36Boot.flags && window.Lumina36Boot.flags.isEnabled("dev_mode")); } catch (e) { }
    if (!devOn) return "";
    var t = V3.lastTrace;
    var parts = [];
    if (t.requestId) parts.push("requestId: " + t.requestId);
    if (t.model) parts.push("model: " + t.model);
    if (t.providerResponseId) parts.push("providerId: " + t.providerResponseId);
    parts.push("AI调用次数: " + V3.aiCallCount);
    return '<details class="v3-diag"><summary>诊断信息</summary><div style="margin-top:6px;word-break:break-all">' + esc(parts.join(" · ")) + '</div></details>';
  }

  /* -------------------------------------------------------------------
   * v3.7.0 交互式出行账本渲染与表单辅助（记一笔 / 自定义分摊 / 部分付或结清 / 部分退款 / 更正）
   * ------------------------------------------------------------------- */
  function openLedgerFormForStop(stopIdx) {
    var mIds = getMemberIds();
    var st = (V3.finalRoute && Array.isArray(V3.finalRoute.timeline) && typeof stopIdx === "number" && V3.finalRoute.timeline[stopIdx])
      ? V3.finalRoute.timeline[stopIdx]
      : null;
    var defaultEstFen = 0;
    if (st && V3.finalCtx && V3.finalCtx.spotsById && V3.finalCtx.spotsById[st.spotId]) {
      var sp = V3.finalCtx.spotsById[st.spotId];
      var per = typeof sp.costMaxFen === "number" ? sp.costMaxFen : (typeof sp.costFen === "number" ? sp.costFen : 0);
      var sh = typeof sp.sharedCostFen === "number" && sp.sharedCostFen > 0 ? sp.sharedCostFen : 0;
      defaultEstFen = per * Math.max(1, mIds.length) + sh;
    }
    var customShares = {};
    var eq = E.splitAmountByMemberIds(defaultEstFen, mIds);
    mIds.forEach(function (id) { customShares[id] = (eq[id] / 100).toFixed(eq[id] % 100 === 0 ? 0 : 2); });
    V3.ledgerForm = {
      stopKey: st ? ("stop:" + stopIdx) : "extra",
      spotId: st ? st.spotId : "",
      spotName: st ? st.name : "额外消费",
      visitId: st ? (st.visitId || (V3.plannedVisitIds && V3.plannedVisitIds[stopIdx]) || "") : "",
      amountYuan: defaultEstFen > 0 ? (defaultEstFen / 100).toFixed(defaultEstFen % 100 === 0 ? 0 : 2) : "",
      payerId: mIds[0] || "A",
      participants: mIds.slice(),
      splitMode: "equal", // equal | custom
      customShares: customShares,
      settlementMode: "settled", // settled | still_owed
      note: ""
    };
    V3.txActionForm = null;
  }

  function v3Svg(kind) {
    var map = {
      wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M16 12.5h5"/><circle cx="16.5" cy="12.5" r="1"/>',
      alert: '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 2.4 17.5a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
      ban: '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>'
    };
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:5px;flex-shrink:0" aria-hidden="true">' + (map[kind] || map.alert) + '</svg>';
  }

  function renderInteractiveLedgerBlock() {
    var sum = V3.ledgerSummary || E.summarizeExpenseLedger(V3.expenseLedger, getMemberIds());
    var mIds = getMemberIds();
    var txs = (V3.expenseLedger && V3.expenseLedger.transactions) ? V3.expenseLedger.transactions : [];
    var out = [];
    out.push('<div style="margin-top:10px;padding:12px;border-radius:14px;background:var(--v3-surface2,#efece4);border:1px solid var(--v3-line,rgba(24,32,30,.10))">');
    out.push('<div class="v3-row" style="justify-content:space-between;margin-bottom:8px"><strong style="font-size:13.5px;display:inline-flex;align-items:center">' + v3Svg("wallet") + '费用明细账本（共 ' + txs.length + ' 笔）</strong><button class="v3-btn sm primary" id="v3OpenAddPayBtn">+ 记一笔</button></div>');

    // 逐人垫付 / 承担总览
    out.push('<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:6px;margin-bottom:8px">');
    mIds.forEach(function (mid) {
      var paidOwn = (sum.memberPaidNetFen && sum.memberPaidNetFen[mid]) || 0;
      var fronted = (sum.memberFrontedNetFen && sum.memberFrontedNetFen[mid]) || 0;
      out.push('<div style="padding:6px 8px;border-radius:8px;background:#fff;border:1px solid #cbd5e1;font-size:11.5px"><strong>' + esc(mid) + '</strong><br>承担 ' + E.fen2yuan(paidOwn) + ' · 垫付 ' + E.fen2yuan(fronted) + '</div>');
    });
    out.push('</div>');

    // 记一笔表单（支持选站点/新访问、实际元金额、付款人、均摊/自定义、已结清/部分付款 + 实时预览）
    if (V3.ledgerForm) {
      var lf = V3.ledgerForm;
      var tl = (V3.finalRoute && Array.isArray(V3.finalRoute.timeline)) ? V3.finalRoute.timeline : [];
      var parsedAmt = E.parseYuanToFenStrict(lf.amountYuan);
      var previewFen = parsedAmt.ok ? parsedAmt.fen : 0;
      var previewShares = lf.splitMode === "custom"
        ? (function () {
          var m = {};
          mIds.forEach(function (id) {
            var r = E.parseYuanToFenStrict((lf.customShares && lf.customShares[id]) || "0");
            m[id] = r.ok ? r.fen : 0;
          });
          return m;
        })()
        : E.splitAmountByMemberIds(previewFen, lf.participants && lf.participants.length ? lf.participants : mIds);
      var previewSum = Object.keys(previewShares).reduce(function (s, k) { return s + previewShares[k]; }, 0);
      var sharePreviewTxt = Object.keys(previewShares).sort().map(function (k) { return k + ":" + E.fen2yuan(previewShares[k]); }).join(" / ");
      var capFen = V3.finalCtx && typeof V3.finalCtx.groupBudgetTotalFen === "number" ? V3.finalCtx.groupBudgetTotalFen : null;
      var newPaidTotal = (sum.paidNetTotalFen || 0) + previewFen;

      out.push('<div style="padding:10px;border-radius:10px;background:#ecfeff;border:1px solid #67e8f9;margin-bottom:8px;font-size:12.5px">');
      out.push('<div class="v3-row" style="justify-content:space-between;margin-bottom:6px"><strong>记录一笔实际消费</strong><button class="v3-btn sm" id="v3CancelLedgerForm">取消</button></div>');
      out.push('<label style="font-size:12px;font-weight:700">关联站点 / 访问</label>');
      out.push('<select class="v3-input" id="v3LfStopSel" style="min-height:42px;margin-bottom:6px">');
      tl.forEach(function (st, i) {
        var val = "stop:" + i;
        out.push('<option value="' + val + '"' + (lf.stopKey === val ? ' selected' : '') + '>第' + (i + 1) + '站 · ' + esc(st.name) + '</option>');
      });
      out.push('<option value="extra"' + (lf.stopKey === "extra" ? ' selected' : '') + '>额外消费 / 新访问（独立计费）</option>');
      out.push('</select>');
      if (lf.stopKey === "extra") {
        out.push('<input class="v3-input" id="v3LfSpotName" value="' + esc(lf.spotName || "") + '" placeholder="消费名称（如：交通/饮品）" style="min-height:40px;margin-bottom:6px">');
      }
      out.push('<div class="v3-row" style="gap:6px;margin-bottom:6px">' +
        '<div style="flex:1"><label style="font-size:12px;font-weight:700">实际金额（元）</label><input class="v3-input" id="v3LfAmount" inputmode="decimal" value="' + esc(lf.amountYuan) + '" placeholder="如 40 或 19.99" style="min-height:42px"></div>' +
        '<div style="width:110px"><label style="font-size:12px;font-weight:700">付款人</label><select class="v3-input" id="v3LfPayer" style="min-height:42px">' +
        mIds.map(function (id) { return '<option value="' + esc(id) + '"' + (lf.payerId === id ? ' selected' : '') + '>' + esc(id) + '</option>'; }).join("") +
        '</select></div></div>');
      out.push('<div class="v3-row" style="gap:6px;margin-bottom:6px">' +
        '<button class="v3-btn sm ' + (lf.splitMode === "equal" ? "primary" : "") + '" id="v3LfModeEq">参与人均摊</button>' +
        '<button class="v3-btn sm ' + (lf.splitMode === "custom" ? "primary" : "") + '" id="v3LfModeCustom">自定义分摊</button>' +
        '<button class="v3-btn sm ' + (lf.settlementMode === "settled" ? "teal" : "") + '" id="v3LfSettledToggle">' + (lf.settlementMode === "settled" ? '✓ 已结清（不补差额）' : '部分付款（余款仍待付）') + '</button>' +
        '</div>');
      if (lf.splitMode === "equal") {
        out.push('<div class="v3-row" style="margin-bottom:6px;font-size:12px"><span>参与人：</span>' + mIds.map(function (id) {
          var checked = !lf.participants || lf.participants.indexOf(id) >= 0;
          return '<label style="display:inline-flex;align-items:center;gap:4px;margin-right:8px"><input type="checkbox" class="v3-lf-part" data-mid="' + esc(id) + '"' + (checked ? ' checked' : '') + '> ' + esc(id) + '</label>';
        }).join("") + '</div>');
      } else {
        out.push('<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(88px,1fr));gap:6px;margin-bottom:6px">');
        mIds.forEach(function (id) {
          out.push('<div><label style="font-size:11.5px">' + esc(id) + ' 承担(元)</label><input class="v3-input v3-lf-custom-share" data-mid="' + esc(id) + '" inputmode="decimal" value="' + esc((lf.customShares && lf.customShares[id]) || "0") + '" style="min-height:38px;padding:6px"></div>');
        });
        out.push('</div>');
      }
      out.push('<input class="v3-input" id="v3LfNote" value="' + esc(lf.note || "") + '" placeholder="备注（可选）" style="min-height:38px;margin-bottom:6px">');
      out.push('<div style="padding:7px 9px;border-radius:8px;background:#fff;font-size:11.5px;color:#0f172a;margin-bottom:8px">' +
        '<div><strong>确认前预览：</strong>分摊 ' + esc(sharePreviewTxt) + (lf.splitMode === "custom" && previewSum !== previewFen ? ' <span style="color:#b91c1c">（分摊合计与总额不一致）</span>' : '') + '</div>' +
        '<div>提交后团队已付净额：' + E.fen2yuan(newPaidTotal) + (capFen != null ? (' · 团队预算上限 ' + E.fen2yuan(capFen) + (newPaidTotal > capFen ? ' · 已超预算，提交后请调整后续行程' : '')) : '') + '</div>' +
        '</div>');
      out.push('<button class="v3-btn sm primary" id="v3LfSubmit" style="width:100%">确认入账（精确按分保存）</button>');
      out.push('</div>');
    }

    // 交易动作抽屉（部分/全额退款 或 更正账单）
    if (V3.txActionForm) {
      var af = V3.txActionForm;
      var remRefundable = (sum.remainingByPaymentId && typeof sum.remainingByPaymentId[af.refPaymentId] === "number")
        ? sum.remainingByPaymentId[af.refPaymentId] : af.origAmountFen;
      out.push('<div style="padding:10px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;margin-bottom:8px;font-size:12.5px">');
      if (af.mode === "refund") {
        out.push('<div class="v3-row" style="justify-content:space-between;margin-bottom:6px"><strong>退款 · ' + esc(af.spotName) + '（剩余可退 ' + E.fen2yuan(remRefundable) + '）</strong><button class="v3-btn sm" id="v3CancelTxAction">取消</button></div>');
        out.push('<input class="v3-input" id="v3AfRefundYuan" inputmode="decimal" value="' + esc(af.amountYuan) + '" placeholder="输入退款金额（元）" style="min-height:42px;margin-bottom:6px">');
        out.push('<label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;font-size:12px"><input type="checkbox" id="v3AfMarkSettled"' + (af.markSettledAfterRefund ? ' checked' : '') + '> <span>该站属降价/优惠退款，退完后视为已结清（不补算差额）</span></label>');
        out.push('<button class="v3-btn sm primary" id="v3AfRefundSubmit" style="width:100%">确认退款</button>');
      } else {
        out.push('<div class="v3-row" style="justify-content:space-between;margin-bottom:6px"><strong>更正账单 · ' + esc(af.spotName) + '（保留原交易关联）</strong><button class="v3-btn sm" id="v3CancelTxAction">取消</button></div>');
        out.push('<div class="v3-row" style="gap:6px;margin-bottom:6px">' +
          '<input class="v3-input" id="v3AfCorrectYuan" inputmode="decimal" value="' + esc(af.amountYuan) + '" placeholder="更正后总额（元）" style="flex:1;min-height:42px">' +
          '<select class="v3-input" id="v3AfCorrectPayer" style="width:96px;min-height:42px">' +
          mIds.map(function (id) { return '<option value="' + esc(id) + '"' + (af.payerId === id ? ' selected' : '') + '>' + esc(id) + '</option>'; }).join("") +
          '</select></div>');
        out.push('<button class="v3-btn sm primary" id="v3AfCorrectSubmit" style="width:100%">确认更正（冲销原记录并生成新实付）</button>');
      }
      out.push('</div>');
    }

    if (!txs.length) {
      out.push('<div style="font-size:12px;color:#475569">暂无已确认支付记录。点击右上「+ 记一笔」或在站点完成时选择费用状态。</div>');
    } else {
      txs.forEach(function (tx) {
        var shareStr = Object.keys(tx.shares || {}).sort().map(function (mid) { return mid + ":" + E.fen2yuan(tx.shares[mid]); }).join(" / ");
        var remLeft = tx.type === "payment" && sum.remainingByPaymentId && typeof sum.remainingByPaymentId[tx.paymentId] === "number"
          ? sum.remainingByPaymentId[tx.paymentId] : 0;
        out.push('<div style="padding:7px 0;border-bottom:1px solid #e2e8f0;font-size:12px">');
        out.push('<div class="v3-row" style="justify-content:space-between"><span><strong>' + (tx.type === "refund" ? "[退款] " : "[实付] ") + esc(tx.spotName || "站点") + '</strong> · ' + E.fen2yuan(tx.amountFen) + '（垫付：' + esc(tx.payerId) + (tx.settlementMode === "settled" ? ' · 已结清' : '') + '）</span>');
        if (tx.type === "payment") {
          out.push('<div class="v3-row" style="gap:4px">');
          if (remLeft > 0) {
            out.push('<button class="v3-btn sm v3-open-refund-btn" data-pid="' + esc(tx.paymentId) + '" data-rem="' + remLeft + '" data-name="' + esc(tx.spotName || "消费") + '" data-vid="' + esc(tx.visitId || "") + '">退款</button>');
          }
          out.push('<button class="v3-btn sm v3-open-correct-btn" data-pid="' + esc(tx.paymentId) + '" data-amt="' + tx.amountFen + '" data-payer="' + esc(tx.payerId) + '" data-name="' + esc(tx.spotName || "消费") + '">更正</button>');
          out.push('</div>');
        }
        out.push('</div><div style="color:#475569;margin-top:2px">分摊：' + esc(shareStr) + (tx.type === "payment" ? (' · 剩余可退 ' + E.fen2yuan(remLeft)) : '') + '</div></div>');
      });
    }
    out.push('</div>');
    return out.join("");
  }

  function renderV3() {
    if (typeof document === "undefined") return;
    var root = ensureOverlay();
    root.hidden = !V3.open;
    if (!V3.open) return;

    var html = [];
    html.push('<div class="v3-head"><div><div class="v3-head-title">Lumina · 只问一句</div><div class="v3-head-sub">仅在分歧改变路线时，向你确认最关键的一步</div></div><button class="v3-btn sm" id="v3CloseBtn">返回</button></div>');
    if (V3.step !== "ledger") {
      var stepKeys = [
        { k: "input", n: "1 需求" },
        { k: "review", n: "2 确认" },
        { k: "decide", n: "3 追问" },
        { k: "result", n: "4 方案" }
      ];
      html.push('<div class="v3-steps">' + stepKeys.map(function (s) {
        return '<div class="v3-step' + (V3.step === s.k ? ' on' : '') + '">' + s.n + '</div>';
      }).join("") + '</div>');
    }

    if (V3.step === "input") {
      html.push('<div class="v3-card">');
      html.push('<div class="v3-row" style="justify-content:space-between;margin-bottom:6px"><strong>输入同行成员需求（2–4 人）</strong><span class="v3-badge">' + esc(V3.timePeriod) + ' · ' + E.min2hm(V3.startMin) + ' 出发</span></div>');
      html.push('<div class="v3-row" style="margin:6px 0 10px;gap:6px">' +
        '<button class="v3-btn sm teal" id="v3OpenOcrImport">截图 OCR 导入</button>' +
        '<button class="v3-btn sm" id="v3OpenVoiceImport">语音听写</button>' +
        '<button class="v3-btn sm" id="v3OpenPasteImport">粘贴整理</button>' +
        '</div>');
      html.push(renderStartTimePills());
      V3.members.forEach(function (m, idx) {
        html.push('<div style="margin-bottom:10px"><div class="v3-row" style="justify-content:space-between"><label style="font-size:12.5px;font-weight:700">成员 ' + esc(m.name) + '</label>' +
          (V3.members.length > 2 ? '<button class="v3-btn sm v3-rm-mem" data-idx="' + idx + '" style="min-height:30px;padding:2px 8px">移除</button>' : '') +
          '</div>');
        html.push('<input class="v3-input v3-mem-input" data-idx="' + idx + '" value="' + esc(m.text) + '" placeholder="输入成员原话，如：我四点要走，别安排爬山"></div>');
      });
      if (V3.members.length < 4) {
        html.push('<div style="margin-bottom:8px"><button class="v3-btn sm" id="v3AddMemBtn">+ 添加成员（最多 4 人）</button></div>');
      }
      // v3.7.0：若已主动开启跨行程偏好记忆且有历史偏好，提示「加入本次 / 忽略」（遵守硬禁忌优先）
      try {
        if (!V3.memoryBannerDismissed && window.Lumina36 && window.Lumina36.v35memory && typeof localStorage !== "undefined") {
          var tokM = readSharedAuthToken();
          if (tokM) {
            var hM = 2166136261;
            for (var hi = 0; hi < tokM.length; hi++) { hM = ((hM << 5) + hM + tokM.charCodeAt(hi)) >>> 0; }
            var memInst = window.Lumina36.v35memory.createMemory({ storage: localStorage, userId: "acct_" + hM.toString(16) });
            var savedMems = memInst.isCrossTripEnabled() ? memInst.list() : [];
            if (savedMems.length) {
              var memTags = savedMems.slice(0, 4).map(function (it) { return it.tag || it.value; }).filter(Boolean);
              html.push('<div style="padding:10px 12px;border-radius:12px;background:rgba(27,94,85,.07);border:1px solid rgba(27,94,85,.18);margin-bottom:10px;font-size:12.5px">' +
                '<div><strong>历史偏好建议：</strong>' + esc(memTags.join("、")) + '（仅软偏好，硬禁忌优先）</div>' +
                '<div class="v3-row" style="margin-top:8px;gap:6px">' +
                '<button class="v3-btn sm primary" id="v3ApplyMemPrefs">加入本次规划</button>' +
                '<button class="v3-btn sm" id="v3IgnoreMemPrefs">忽略</button>' +
                '</div></div>');
            }
          }
        }
      } catch (e) { }
      html.push('<div class="v3-row" style="justify-content:space-between;margin:10px 0;gap:8px">' +
        '<label style="display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--v3-ink);cursor:pointer">' +
        '<input type="checkbox" id="v3CloudOptIn" style="width:18px;height:18px;flex-shrink:0" ' + (V3.cloudOptIn ? "checked" : "") + '> ' +
        '<span>启用云端语义理解</span></label>' +
        '<button type="button" class="v3-btn sm" id="v3PrivacyTipBtn" style="min-height:32px;padding:4px 10px;font-size:11.5px">隐私说明</button></div>');
      if (V3.cloudNotice) html.push('<div style="font-size:12.5px;color:#0f766e;margin:6px 0">' + esc(V3.cloudNotice) + '</div>');
      html.push(renderDiagnosticDrawer());
      html.push('<div class="v3-row"><button class="v3-btn primary" id="v3ParseBtn" style="flex:1"' + (V3.inFlight ? ' disabled' : '') + '>' + (V3.inFlight ? '正在请求云端 AI…' : '解析需求 →') + '</button></div>');
      html.push('</div>');
    }

    if (V3.step === "review") {
      var srcLabel = V3.parseSource === "cloud" ? "云端 AI" : (V3.parseSource === "manual" ? "人工修正" : "本地规则");
      html.push('<div class="v3-card">');
      html.push('<div class="v3-row" style="justify-content:space-between"><strong>2. 确认理解与条件</strong><span class="v3-badge ' + (V3.parseSource === "cloud" ? "ok" : "") + '">' + srcLabel + '</span></div>');
      if (V3.cloudNotice) html.push('<div style="font-size:12.5px;color:#334155;margin:6px 0;line-height:1.45">' + esc(V3.cloudNotice) + '</div>');
      html.push(renderStartTimePills());
      V3.members.forEach(function (m) {
        html.push('<div style="font-size:13px;padding:8px 10px;background:#f8fafc;border-radius:10px;margin:4px 0;line-height:1.45"><strong>成员 ' + esc(m.name) + '：</strong>' + renderMemberTextWithHighlight(m) + '</div>');
      });
      html.push('<div style="margin-top:12px;font-size:13px;font-weight:700">已识别条件</div>');
      if (!V3.facts.length) {
        html.push('<div style="font-size:12.5px;color:#475569;padding:8px 0">暂未识别出明确条件，可返回补充原话。</div>');
      }
      V3.facts.forEach(function (f, fi) {
        html.push('<div style="padding:10px 0;border-bottom:1px solid #e2e8f0">');
        html.push('<div class="v3-row" style="justify-content:space-between;align-items:flex-start">');
        html.push('<div class="v3-fact-ev" data-fi="' + fi + '" style="cursor:pointer;flex:1;font-size:13.5px;line-height:1.45"><span class="v3-badge ' + f.kind + '">' + (f.kind === "hard" ? "硬限制" : "软偏好") + '</span> <strong>成员 ' + esc(f.member) + '</strong> · ' + formatFactNatural(f) + '<div style="font-size:12px;color:#475569;margin-top:2px">原文依据：「' + esc(f.evidence) + '」</div></div>');
        html.push('<div class="v3-row" style="gap:6px">');
        if (f.field === "budgetTotalFen" || f.field === "budgetPerPersonFen") {
          html.push('<button class="v3-btn sm v3-edit-fact" data-fi="' + fi + '">改金额</button>');
          html.push('<button class="v3-btn sm v3-flip-fact" data-fi="' + fi + '">' + (f.field === "budgetTotalFen" ? "改个人" : "改全队") + '</button>');
        } else if (f.field === "returnByMin" || f.field === "departLastByMin") {
          html.push('<button class="v3-btn sm v3-edit-fact" data-fi="' + fi + '">改时间</button>');
          html.push('<button class="v3-btn sm v3-flip-fact" data-fi="' + fi + '">' + (f.field === "returnByMin" ? "改离开" : "改返回") + '</button>');
        }
        html.push('<button class="v3-btn sm v3-del-fact" data-fi="' + fi + '">删除</button>');
        html.push('</div></div></div>');
      });
      if (V3.conflicts.length) {
        V3.conflicts.forEach(function (c) {
          html.push('<div style="margin-top:8px;padding:10px 12px;border-radius:12px;background:rgba(192,57,43,.09);color:#b03024;font-size:12.5px;display:flex;align-items:flex-start">' + v3Svg("alert") + '<span>冲突提示：' + esc(c.message) + '</span></div>');
        });
      }
      html.push(renderDiagnosticDrawer());
      html.push('<div class="v3-row" style="margin-top:12px"><button class="v3-btn" id="v3BackInput">← 修改原话</button><button class="v3-btn primary" id="v3ClarifyBtn" style="flex:1">计算行程与「只问一句」→</button></div>');
      html.push('</div>');
    }

    if (V3.step === "decide" && V3.decision) {
      var d = V3.decision;
      html.push('<div class="v3-card">');
      html.push(renderStartTimePills());
      if (d.status === "needs_missing_info") {
        html.push('<div class="v3-row"><span class="v3-badge hard">关键信息缺失</span><strong>补充确认后才可生成正式行程</strong></div>');
        (d.criticalMissing || []).forEach(function (cm) {
          html.push('<div style="margin:8px 0;padding:10px 12px;background:rgba(192,57,43,.09);border-radius:12px;font-size:13px;color:#b03024">' + v3Svg("alert") + esc(cm.text) + '</div>');
          if (cm.category === "budget") {
            html.push('<div class="v3-row" style="margin-bottom:8px"><input id="v3BudgetQuickInput" class="v3-input" type="number" min="0" placeholder="输入全队总预算（元），如 90" style="flex:1;margin-top:0"><button class="v3-btn primary" id="v3BudgetQuickApply">补充全队预算</button></div>');
          }
          html.push('<button class="v3-btn v3-dismiss-missing" data-text="' + esc(cm.text) + '" style="width:100%;margin-bottom:6px">明确无此限制，继续计算</button>');
        });
        html.push('<div class="v3-row" style="margin-top:8px"><button class="v3-btn" id="v3BackReview" style="flex:1">← 返回修改条件</button></div>');
      } else if (d.status === "search_limit_exceeded") {
        html.push('<div class="v3-row"><span class="v3-badge warn">组合数超限</span><strong>暂未完成全局安全校验</strong></div>');
        html.push('<p style="font-size:13px;color:var(--v3-mute);margin:8px 0">' + esc(d.limitReason || "待确认问题过多，已停止自动放行，请先返回简化或明确部分条件。") + '</p>');
        html.push('<div class="v3-row"><button class="v3-btn" id="v3BackReview" style="flex:1">← 返回修改条件</button></div>');
      } else if (d.status === "insufficient_data") {
        html.push('<strong style="display:inline-flex;align-items:center;color:#a64b2c">' + v3Svg("alert") + '数据不足，暂无法验证预算或路程</strong><p style="font-size:13px;line-height:1.55;color:var(--v3-mute);margin:8px 0 12px">' + esc((d.unknownDataReasons || []).join("；")) + '</p>');
        html.push('<div class="v3-row"><button class="v3-btn" id="v3BackReview" style="flex:1">← 返回修改条件</button></div>');
      } else if (d.status === "infeasible") {
        html.push('<strong style="display:inline-flex;align-items:center;color:#b03024">' + v3Svg("ban") + '当前条件下暂无可行路线</strong><p style="font-size:13px;line-height:1.55;color:#b03024;margin:8px 0 12px">' + esc((d.infeasibleReasons || []).join("；")) + '</p>');
        html.push('<div class="v3-row"><button class="v3-btn" id="v3BackReview" style="flex:1">← 返回修改条件</button></div>');
      } else if (!d.shouldAsk) {
        html.push('<div class="v3-row"><span class="v3-badge ok">无需打断</span><strong>全部理解下最优路线一致</strong></div>');
        html.push('<p style="font-size:13px;color:#334155;margin:8px 0">经全局联合求解确认，当前歧义不会改变最优路线，直接展示共同可行方案。</p>');
        html.push('<button class="v3-btn primary" id="v3SkipBtn" style="width:100%">查看共同可行方案 →</button>');
      } else {
        var q = d.topQuestion;
        html.push('<div class="v3-row" style="justify-content:space-between"><span class="v3-badge hard">只问这一句</span><span style="font-size:11.5px;color:#475569">全局 ' + (d.totalCombinations || 2) + ' 情景 · ' + d.computeMs + 'ms</span></div>');
        html.push('<h3 style="margin:10px 0 8px;font-size:16px;line-height:1.45">' + esc(q.prompt) + '</h3>');
        html.push('<div style="font-size:13px;background:#f0fdfa;border:1px solid #99f6e4;padding:10px 12px;border-radius:12px;color:#115e59;margin-bottom:12px;line-height:1.5"><strong>为什么先问这个：</strong>' + esc(q.explanation) + '</div>');

        // 整行可点的自然语言选项按钮（替代孤立 A/B 标签，窄屏大字自然换行）
        [0, 1].forEach(function (idx) {
          var r = idx === 0 ? q.branchAPreview : q.branchBPreview;
          var summaryLine = r
            ? (r.timeline.map(function (st) { return st.name; }).join(" → ") + "（预计 " + E.min2hm(r.returnMin) + " 返回集合点）")
            : ("当前条件下无可行路线");
          html.push('<button class="v3-opt-btn ' + (idx === 0 ? "primary-opt" : "") + '" id="' + (idx === 0 ? "v3PickA" : "v3PickB") + '">');
          html.push('<div>' + esc(q.options[idx].label) + '</div>');
          html.push('<div style="font-size:12px;font-weight:500;color:' + (r ? "#0f766e" : "#b91c1c") + ';margin-top:4px">' + esc(summaryLine) + '</div>');
          html.push('</button>');
        });

        // 仅存在至少一条可行预览时绘制地图对比
        if (q.branchAPreview || q.branchBPreview) {
          html.push('<div class="v3-row" style="margin:6px 0"><button class="v3-btn sm ' + (V3.activeBranch === "A" ? "primary" : "") + '" id="v3TabA" style="flex:1">预览：' + esc(q.options[0].label) + '</button><button class="v3-btn sm ' + (V3.activeBranch === "B" ? "warn" : "") + '" id="v3TabB" style="flex:1">预览：' + esc(q.options[1].label) + '</button></div>');
          html.push('<canvas id="v3MapCanvas" style="width:100%;height:190px;border-radius:12px;display:block;margin-bottom:10px"></canvas>');
        }

        // 自填答案入口（支持具体时刻 HH:MM 或具体金额元）
        var optField0 = q.options && q.options[0] ? q.options[0].field : "";
        var customHint = (optField0 === "budgetTotalFen" || optField0 === "budgetPerPersonFen")
          ? "或自填具体预算（元，如 120）"
          : "或自填具体返回时刻（如 16:30）";
        html.push('<div class="v3-row" style="margin:8px 0"><input class="v3-input" id="v3SelfAnswerInput" placeholder="' + customHint + '" style="flex:1;margin-top:0"><button class="v3-btn sm primary" id="v3SelfAnswerApply">按自填确认</button></div>');

        html.push('<div class="v3-row" style="margin-top:8px"><button class="v3-btn" id="v3SkipBtn" style="flex:1">暂不确定</button><button class="v3-btn" id="v3BackReview">修改上一步</button></div>');
      }
      html.push(renderDiagnosticDrawer());
      html.push('</div>');
    }

    if (V3.step === "result") {
      html.push('<div class="v3-card">');
      html.push('<div class="v3-row" style="justify-content:space-between"><strong>最终可行方案</strong>' + (V3.history.length ? '<button class="v3-btn sm warn" id="v3UndoBtn">↩ 撤销上一步</button>' : '') + '</div>');
      html.push(renderStartTimePills());
      if (V3.selectedAnswer) {
        html.push('<div style="font-size:12.5px;color:#334155;margin:4px 0 8px">已确认：' + esc(V3.selectedAnswer.label) + '</div>');
      }
      if (V3.ledgerError) {
        html.push('<div style="padding:8px 10px;border-radius:10px;background:rgba(192,57,43,.09);color:#b03024;font-size:12.5px;margin-bottom:8px">' + v3Svg("alert") + esc(V3.ledgerError) + '</div>');
      }
      if (V3.routeStale) {
        html.push('<div style="padding:10px 12px;border-radius:12px;background:rgba(192,57,43,.09);color:#b03024;font-size:13px;margin-bottom:10px">' + v3Svg("alert") + '当前路线已过期或未通过最新预算/时间核验，已禁用正式导航，请重新计算或调整条件。</div>');
      }
      if (V3.expenseLedger && V3.expenseLedger.unverifiedLegacySpentFen > 0) {
        html.push('<div style="padding:10px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;font-size:12.5px;margin-bottom:10px"><strong>待核对历史已花金额：' + E.fen2yuan(V3.expenseLedger.unverifiedLegacySpentFen) + '</strong><div class="v3-row" style="margin-top:6px"><button class="v3-btn sm primary" id="v3ConfirmLegacyBtn">确认为实付</button><button class="v3-btn sm" id="v3ClearLegacyBtn">忽略该历史金额</button></div></div>');
      }

      if (V3.finalRoute) {
        var fr = V3.finalRoute;
        var paidFen = typeof fr.spentTotalFen === "number" ? fr.spentTotalFen : (V3.spentTotalFen || 0);
        var remFen = fr.remainingGroupCostFen;
        var totFen = fr.totalGroupCostFen;
        var capFen = V3.finalCtx && typeof V3.finalCtx.groupBudgetTotalFen === "number" ? V3.finalCtx.groupBudgetTotalFen : null;
        var diffTxt = (capFen != null && totFen != null)
          ? (totFen <= capFen ? ("余 " + E.fen2yuan(capFen - totFen)) : ("超 " + E.fen2yuan(totFen - capFen)))
          : "未设上限";

        html.push('<div class="v3-metrics" style="margin-bottom:10px">');
        html.push('<div><div style="opacity:.75">预计返程</div><strong style="font-size:15px">' + E.min2hm(fr.returnMin) + '</strong>（余 ' + (fr.returnMarginMin != null ? fr.returnMarginMin + '分' : '—') + '）</div>');
        html.push('<div><div style="opacity:.75">已付净额 / 待付</div><strong style="font-size:14px">' + E.fen2yuan(paidFen) + ' / ' + (remFen != null ? E.fen2yuan(remFen) : '待核实') + '</strong></div>');
        html.push('<div><div style="opacity:.75">预计总额</div><strong style="font-size:15px">' + (totFen != null ? E.fen2yuan(totFen) : '待核实') + '</strong></div>');
        html.push('<div><div style="opacity:.75">预算差额</div><strong style="font-size:14px">' + esc(diffTxt) + '</strong></div>');
        html.push('</div>');

        if (!V3.routeStale) {
          html.push('<canvas id="v3ResultCanvas" style="width:100%;height:175px;border-radius:12px;display:block;margin-bottom:10px"></canvas>');
        }

        // 竖向时间线（完整站名换行 + 返程单列）
        html.push('<div style="font-size:13px;font-weight:700;margin-bottom:6px">行程时间线：</div>');
        fr.timeline.forEach(function (st, idx) {
          var done = idx < V3.completedCount;
          html.push('<div style="padding:10px 12px;background:' + (done ? "#dcfce7" : "#f8fafc") + ';border-left:4px solid ' + (done ? "#16a34a" : "#0f766e") + ';border-radius:10px;margin-bottom:6px;font-size:13.5px;line-height:1.45">');
          html.push('<div><strong>' + (idx + 1) + '. ' + esc(st.name) + (done ? ' [已完成]' : '') + '</strong></div>');
          html.push('<div style="font-size:12.5px;color:#475569;margin-top:2px">' + E.min2hm(st.arriveMin) + ' – ' + E.min2hm(st.departMin) + '（路程约 ' + st.travelMin + ' 分钟，估算）</div>');
          html.push('</div>');
        });
        html.push('<div style="padding:10px 12px;background:#f0fdfa;border-left:4px solid #0284c7;border-radius:10px;margin-bottom:10px;font-size:13px"><strong>返程：返回 ' + esc(V3.meetingName) + '</strong><div style="font-size:12.5px;color:#475569;margin-top:2px">预计 ' + E.min2hm(fr.returnMin) + ' 抵达（含回程 ' + fr.returnTravelMin + ' 分钟 + ' + fr.returnBufferMin + ' 分钟缓冲）</div></div>');

        // 硬约束核验区与成员偏好区分开展示（无偏好禁止显示“0/0 已满足”）
        html.push('<div style="padding:9px 11px;border-radius:10px;background:#f0fdf4;border:1px solid #bbf7d0;font-size:12.5px;color:#166534;margin-bottom:8px"><strong>硬约束核验：</strong>' + (V3.routeStale ? '存在待重新核验的变化' : '全部已确认时间、禁忌与预算硬限制均满足') + '</div>');

        html.push('<div style="margin-top:8px;font-size:13px;font-weight:700">成员偏好覆盖：</div>');
        (fr.memberFairness || []).forEach(function (mf) {
          html.push('<div class="v3-row" style="justify-content:space-between;padding:5px 0;font-size:13px">');
          if (mf.prefsTotal === 0) {
            html.push('<span><strong>成员 ' + esc(mf.name) + '</strong>：未设置可统计的偏好</span>');
          } else {
            html.push('<span><strong>成员 ' + esc(mf.name) + '</strong>：满足 ' + mf.prefsHit + '/' + mf.prefsTotal + (mf.missedPrefs.length ? '（未满足：' + esc(mf.missedPrefs.join("、")) + '）' : '（已全部满足）') + '</span>');
            if (mf.missedPrefs.length) {
              html.push('<button class="v3-btn sm warn v3-fight-btn" data-mid="' + esc(mf.id) + '" data-tag="' + esc(mf.missedPrefs[0]) + '">替 ' + esc(mf.name) + ' 争取「' + esc(mf.missedPrefs[0]) + '」</button>');
            }
          }
          html.push('</div>');
        });

        if (V3.fightResult) {
          var r = V3.fightResult.res;
          html.push('<div style="margin-top:8px;padding:10px;border-radius:10px;background:#fefce8;border:1px solid #fde047;font-size:13px">');
          if (r.ok) {
            html.push('<div><strong>争取试算结果：</strong>' + esc(r.tradeoffText) + '</div><button class="v3-btn sm teal" id="v3AdoptFight" style="margin-top:6px">采用该调整方案</button>');
          } else {
            html.push('<div><strong>无法争取：</strong>' + esc(r.reason) + '</div>');
          }
          html.push('</div>');
        }

        // 费用明细与交互式账本区（v3.7.0：记一笔 / 自定义分摊 / 付款人 / 部分付或结清 / 部分退款 / 更正账单）
        html.push(renderInteractiveLedgerBlock());

        if (V3.pendingCompleteStopIdx !== null) {
          html.push('<div style="margin-top:10px;padding:10px;border-radius:12px;background:#f0fdfa;border:1px solid #5eead4">');
          html.push('<div style="font-size:13px;font-weight:700;margin-bottom:8px">第 ' + (V3.pendingCompleteStopIdx + 1) + ' 站完成确认——请选择费用状态：</div>');
          html.push('<div class="v3-row"><button class="v3-btn sm primary" id="v3PayConfirmPaid">确认已支付</button><button class="v3-btn sm teal" id="v3PayConfirmCustom">自定义记一笔</button><button class="v3-btn sm" id="v3PayConfirmUnpaid">尚未支付</button><button class="v3-btn sm warn" id="v3PayConfirmUnknown">费用待确认</button></div>');
          html.push('</div>');
        }

        html.push('<div class="v3-row" style="margin-top:12px">');
        html.push('<button class="v3-btn" id="v3MarkDoneBtn" style="flex:1">' + (V3.completedCount > 0 ? '取消第1站完成' : '标记第1站已完成') + '</button>');
        html.push('<button class="v3-btn warn" id="v3Early30Btn" style="flex:1">临时提前30分返程</button>');
        html.push('</div>');
        html.push('<div class="v3-row" style="margin-top:8px">');
        html.push('<button class="v3-btn primary" id="v3ProjectMapBtn" style="flex:1"' + (V3.routeStale ? ' disabled' : '') + '>投屏到首页实时地图</button>');
        html.push('<button class="v3-btn teal" id="v3OpenGuardianBtn">开始守护</button>');
        html.push('</div>');
        html.push('<div class="v3-row" style="margin-top:8px">');
        html.push('<button class="v3-btn sm" id="v3OpenRouteTrafficBtn" style="flex:1">路线与交通</button>');
        html.push('<button class="v3-btn sm" id="v3ShareBtn" style="flex:1">脱敏分享</button>');
        html.push('<button class="v3-btn sm warn" id="v3FinishTripBtn" style="flex:1">结束并复盘</button>');
        html.push('</div>');
      } else {
        html.push('<p style="color:#991b1b;font-size:13px;line-height:1.5">当前条件下暂无可行路线，可点击撤销或返回修改条件。</p>');
      }
      html.push('<div class="v3-row" style="margin-top:10px"><button class="v3-btn" id="v3ReAnswerBtn" style="flex:1">← 改答「只问一句」</button></div>');
      html.push(renderDiagnosticDrawer());
      html.push('</div>');
    }

    if (V3.step === "ledger") {
      html.push('<div class="v3-card">');
      html.push('<div class="v3-row" style="justify-content:space-between;margin-bottom:10px"><strong style="font-size:16px">出行账本 · ' + esc(V3.tripTitle) + '</strong><button class="v3-btn sm" id="v3LedgerBackBtn">' + (V3.finalRoute ? '返回行程' : '返回规划') + '</button></div>');
      if (V3.ledgerError) {
        html.push('<div style="padding:8px 10px;border-radius:10px;background:rgba(192,57,43,.10);color:#b03024;font-size:12.5px;margin-bottom:8px">' + esc(V3.ledgerError) + '</div>');
      }
      html.push(renderInteractiveLedgerBlock());
      html.push('</div>');
    }

    root.innerHTML = html.join("");
    bindEvents(root);

    var mapCanvas = document.getElementById("v3MapCanvas");
    if (mapCanvas && V3.decision && V3.decision.topQuestion) {
      drawCompareCanvas(mapCanvas, V3.decision.topQuestion.branchAPreview, V3.decision.topQuestion.branchBPreview, V3.activeBranch, V3.finalCtx);
    }
    var resCanvas = document.getElementById("v3ResultCanvas");
    if (resCanvas && V3.finalRoute && !V3.routeStale) {
      drawCompareCanvas(resCanvas, V3.finalRoute, null, "A", V3.finalCtx);
    }
  }

  function bindEvents(root) {
    var closeBtn = root.querySelector("#v3CloseBtn");
    if (closeBtn) closeBtn.onclick = function () {
      cancelActiveRequest("closed");
      V3.open = false;
      notifyNativeChromeHidden(false);
      renderV3();
    };

    root.querySelectorAll(".v3-start-pill").forEach(function (btn) {
      btn.onclick = function () { setStartMin(Number(btn.getAttribute("data-min"))); };
    });

    root.querySelectorAll(".v3-mem-input").forEach(function (inp) {
      inp.oninput = function () {
        var idx = Number(inp.getAttribute("data-idx"));
        if (V3.members[idx]) {
          V3.members[idx].text = inp.value;
          markInputDirty("text_edited");
        }
      };
    });
    var optIn = root.querySelector("#v3CloudOptIn");
    if (optIn) optIn.onchange = function () {
      V3.cloudOptIn = optIn.checked;
      if (!V3.cloudOptIn) cancelActiveRequest("consent_revoked");
      renderV3();
    };
    var privTip = root.querySelector("#v3PrivacyTipBtn");
    if (privTip) privTip.onclick = function () {
      var lines = [
        "默认仅在本地解析你的出行需求，不向云端发送任何文字。",
        "开启「云端语义理解」后，系统会先对手机号、身份证号等敏感信息脱敏，再通过安全链路发送至语义理解服务以提升口语识别准确度。",
        "你可随时取消勾选以停止云端请求。"
      ];
      if (window.Lumina36Boot && typeof window.Lumina36Boot.openInfoModal === "function") {
        window.Lumina36Boot.openInfoModal("隐私与云端解析说明", lines);
      } else if (typeof alert === "function") {
        alert(lines.join("\n\n"));
      }
    };

    var parseBtn = root.querySelector("#v3ParseBtn");
    if (parseBtn) parseBtn.onclick = runParse;

    var backInput = root.querySelector("#v3BackInput");
    if (backInput) backInput.onclick = function () { V3.step = "input"; renderV3(); };

    var clarifyBtn = root.querySelector("#v3ClarifyBtn");
    if (clarifyBtn) clarifyBtn.onclick = runClarify;

    root.querySelectorAll(".v3-fact-ev").forEach(function (el) {
      el.onclick = function () {
        var f = V3.facts[Number(el.getAttribute("data-fi"))];
        if (f) { V3.highlightEvidence = { member: f.member, evidence: f.evidence }; renderV3(); }
      };
    });
    root.querySelectorAll(".v3-edit-fact").forEach(function (btn) {
      btn.onclick = function () {
        var fi = Number(btn.getAttribute("data-fi"));
        var f = V3.facts[fi];
        if (!f || typeof prompt !== "function") return;
        var hint = (f.field === "budgetTotalFen" || f.field === "budgetPerPersonFen")
          ? ("请输入新金额（元），当前 " + (f.value / 100))
          : ("请输入新时间（HH:MM），当前 " + E.min2hm(f.value));
        var ans = prompt(hint);
        if (ans != null && String(ans).trim() !== "") updateFactValue(fi, ans);
      };
    });
    root.querySelectorAll(".v3-del-fact").forEach(function (btn) {
      btn.onclick = function () {
        V3.facts.splice(Number(btn.getAttribute("data-fi")), 1);
        V3.parseSource = "manual";
        V3.inputRevision += 1;
        V3.routeStale = true;
        saveDraft();
        renderV3();
      };
    });
    root.querySelectorAll(".v3-flip-fact").forEach(function (btn) {
      btn.onclick = function () {
        var fi = Number(btn.getAttribute("data-fi"));
        var f = V3.facts[fi];
        if (!f) return;
        if (f.field === "budgetTotalFen") f.field = "budgetPerPersonFen";
        else if (f.field === "budgetPerPersonFen") f.field = "budgetTotalFen";
        else if (f.field === "returnByMin") f.field = "departLastByMin";
        else if (f.field === "departLastByMin") f.field = "returnByMin";
        V3.parseSource = "manual";
        V3.inputRevision += 1;
        V3.routeStale = true;
        saveDraft();
        renderV3();
      };
    });

    // Step 1 多模态导入与成员增删
    ["v3OpenOcrImport", "v3OpenVoiceImport", "v3OpenPasteImport"].forEach(function (bid) {
      var b = root.querySelector("#" + bid);
      if (b) b.onclick = function () {
        if (window.Lumina36Boot && typeof window.Lumina36Boot.openEntry === "function") {
          window.Lumina36Boot.openEntry("v31_import");
        }
      };
    });
    var addMemBtn = root.querySelector("#v3AddMemBtn");
    if (addMemBtn) addMemBtn.onclick = function () {
      if (V3.members.length >= 4) return;
      var labels = ["A", "B", "C", "D"];
      var used = {};
      V3.members.forEach(function (m) { used[m.id] = true; });
      var nextId = labels.filter(function (l) { return !used[l]; })[0] || ("M" + (V3.members.length + 1));
      V3.members.push({ id: nextId, name: nextId, text: "" });
      markInputDirty("member_added");
      saveDraft();
      renderV3();
    };
    var applyMemBtn = root.querySelector("#v3ApplyMemPrefs");
    if (applyMemBtn) applyMemBtn.onclick = function () {
      try {
        var tokM = readSharedAuthToken();
        if (tokM && window.Lumina36 && window.Lumina36.v35memory && typeof localStorage !== "undefined") {
          var hM = 2166136261;
          for (var hi = 0; hi < tokM.length; hi++) { hM = ((hM << 5) + hM + tokM.charCodeAt(hi)) >>> 0; }
          var memInst = window.Lumina36.v35memory.createMemory({ storage: localStorage, userId: "acct_" + hM.toString(16) });
          var items = memInst.list();
          var allText = V3.members.map(function (m) { return m.text || ""; }).join(" ");
          var tags = items.map(function (it) { return String(it.tag || it.value || "").trim(); }).filter(function (t) {
            if (!t) return false;
            if (allText.indexOf("不" + t) >= 0 || allText.indexOf("别" + t) >= 0 || allText.indexOf("不要" + t) >= 0) return false;
            return true;
          });
          if (tags.length && V3.members.length) {
            var m0 = V3.members[0];
            var addTxt = "想" + tags.slice(0, 3).join("、");
            if (String(m0.text || "").indexOf(addTxt) < 0) {
              m0.text = (m0.text ? (m0.text + "，") : "") + addTxt;
            }
          }
        }
      } catch (e) { }
      V3.memoryBannerDismissed = true;
      markInputDirty("memory_applied");
      saveDraft();
      renderV3();
    };
    var ignoreMemBtn = root.querySelector("#v3IgnoreMemPrefs");
    if (ignoreMemBtn) ignoreMemBtn.onclick = function () {
      V3.memoryBannerDismissed = true;
      renderV3();
    };
    root.querySelectorAll(".v3-rm-mem").forEach(function (btn) {
      btn.onclick = function () {
        var idx = Number(btn.getAttribute("data-idx"));
        if (V3.members.length > 2 && V3.members[idx]) {
          V3.members.splice(idx, 1);
          markInputDirty("member_removed");
          saveDraft();
          renderV3();
        }
      };
    });

    // Step 3 自填答案
    var selfAnsBtn = root.querySelector("#v3SelfAnswerApply");
    if (selfAnsBtn) selfAnsBtn.onclick = function () {
      var inp = root.querySelector("#v3SelfAnswerInput");
      var raw = inp ? String(inp.value || "").trim() : "";
      if (!raw || !V3.decision || !V3.decision.topQuestion) return;
      var q = V3.decision.topQuestion;
      var f0 = q.options && q.options[0] ? q.options[0].field : "returnByMin";
      var val = null;
      var field = f0;
      if (f0 === "budgetTotalFen" || f0 === "budgetPerPersonFen") {
        var pf = E.parseYuanToFenStrict(raw);
        if (!pf.ok) { V3.ledgerError = pf.error; renderV3(); return; }
        val = pf.fen;
      } else {
        var m = raw.match(/^(\d{1,2})[:：](\d{2})$/);
        if (!m) { V3.cloudNotice = "请按 HH:MM 格式输入时刻，例如 16:30"; renderV3(); return; }
        val = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
        field = "returnByMin";
      }
      pushHistory("自填回答 " + q.member + "：" + raw);
      V3.answeredMap[q.id] = {
        questionId: q.id,
        member: q.member,
        optionIdx: -1,
        option: { field: field, value: val, label: "自填：" + raw }
      };
      delete V3.skippedIds[q.id];
      V3.selectedAnswer = { questionId: q.id, optionIdx: -1, label: q.member + " · 自填 " + raw };
      evaluateDecisionLoop();
    };

    root.querySelectorAll(".v3-dismiss-missing").forEach(function (btn) {
      btn.onclick = function () { dismissMissingItem(btn.getAttribute("data-text")); };
    });
    var budgetQuickApply = root.querySelector("#v3BudgetQuickApply");
    if (budgetQuickApply) budgetQuickApply.onclick = function () {
      var inp = root.querySelector("#v3BudgetQuickInput");
      if (inp && inp.value !== "") supplementGroupBudgetYuan(Number(inp.value));
    };

    var tabA = root.querySelector("#v3TabA");
    if (tabA) tabA.onclick = function () { V3.activeBranch = "A"; renderV3(); };
    var tabB = root.querySelector("#v3TabB");
    if (tabB) tabB.onclick = function () { V3.activeBranch = "B"; renderV3(); };
    var pickA = root.querySelector("#v3PickA");
    if (pickA) pickA.onclick = function () { chooseOption(0); };
    var pickB = root.querySelector("#v3PickB");
    if (pickB) pickB.onclick = function () { chooseOption(1); };
    var skipBtn = root.querySelector("#v3SkipBtn");
    if (skipBtn) skipBtn.onclick = skipQuestion;
    var backReview = root.querySelector("#v3BackReview");
    if (backReview) backReview.onclick = function () { V3.step = "review"; renderV3(); };

    var undoBtn = root.querySelector("#v3UndoBtn");
    if (undoBtn) undoBtn.onclick = undoLastStep;
    var markDone = root.querySelector("#v3MarkDoneBtn");
    if (markDone) markDone.onclick = function () {
      if (V3.completedCount > 0) {
        unmarkFirstStopDone();
      } else {
        V3.pendingCompleteStopIdx = 0;
        renderV3();
      }
    };
    var payPaid = root.querySelector("#v3PayConfirmPaid");
    if (payPaid) payPaid.onclick = function () { markStopComplete(V3.pendingCompleteStopIdx || 0, "paid"); };
    var payCustom = root.querySelector("#v3PayConfirmCustom");
    if (payCustom) payCustom.onclick = function () {
      var idx = V3.pendingCompleteStopIdx || 0;
      V3.pendingCompleteStopIdx = null;
      openLedgerFormForStop(idx);
      renderV3();
    };
    var payUnpaid = root.querySelector("#v3PayConfirmUnpaid");
    if (payUnpaid) payUnpaid.onclick = function () { markStopComplete(V3.pendingCompleteStopIdx || 0, "unpaid"); };
    var payUnknown = root.querySelector("#v3PayConfirmUnknown");
    if (payUnknown) payUnknown.onclick = function () { markStopComplete(V3.pendingCompleteStopIdx || 0, "unknown"); };

    // v3.7.0 完整交互式账本事件绑定（记一笔 / 自定义分摊 / 部分退款 / 更正）
    var openAddPayBtn = root.querySelector("#v3OpenAddPayBtn");
    if (openAddPayBtn) openAddPayBtn.onclick = function () {
      openLedgerFormForStop(V3.finalRoute && V3.finalRoute.timeline && V3.finalRoute.timeline.length ? 0 : null);
      renderV3();
    };
    var cancelLf = root.querySelector("#v3CancelLedgerForm");
    if (cancelLf) cancelLf.onclick = function () { V3.ledgerForm = null; renderV3(); };
    if (V3.ledgerForm) {
      var lfStop = root.querySelector("#v3LfStopSel");
      if (lfStop) lfStop.onchange = function () {
        var v = lfStop.value;
        if (v === "extra") {
          V3.ledgerForm.stopKey = "extra";
          V3.ledgerForm.spotId = "";
          V3.ledgerForm.visitId = "v_extra_" + V3.tripId + "_" + (++V3.visitSeq);
          V3.ledgerForm.spotName = "额外消费";
        } else if (v.indexOf("stop:") === 0) {
          openLedgerFormForStop(parseInt(v.slice(5), 10));
        }
        renderV3();
      };
      var lfSpotName = root.querySelector("#v3LfSpotName");
      if (lfSpotName) lfSpotName.oninput = function () { V3.ledgerForm.spotName = lfSpotName.value; };
      var lfAmt = root.querySelector("#v3LfAmount");
      if (lfAmt) lfAmt.oninput = function () { V3.ledgerForm.amountYuan = lfAmt.value; };
      if (lfAmt) lfAmt.onblur = function () { renderV3(); };
      var lfPayer = root.querySelector("#v3LfPayer");
      if (lfPayer) lfPayer.onchange = function () { V3.ledgerForm.payerId = lfPayer.value; renderV3(); };
      var lfEq = root.querySelector("#v3LfModeEq");
      if (lfEq) lfEq.onclick = function () { V3.ledgerForm.splitMode = "equal"; renderV3(); };
      var lfCustom = root.querySelector("#v3LfModeCustom");
      if (lfCustom) lfCustom.onclick = function () { V3.ledgerForm.splitMode = "custom"; renderV3(); };
      var lfSettle = root.querySelector("#v3LfSettledToggle");
      if (lfSettle) lfSettle.onclick = function () {
        V3.ledgerForm.settlementMode = V3.ledgerForm.settlementMode === "settled" ? "still_owed" : "settled";
        renderV3();
      };
      root.querySelectorAll(".v3-lf-part").forEach(function (cb) {
        cb.onchange = function () {
          var checkedIds = [];
          root.querySelectorAll(".v3-lf-part").forEach(function (x) {
            if (x.checked) checkedIds.push(x.getAttribute("data-mid"));
          });
          V3.ledgerForm.participants = checkedIds.length ? checkedIds : getMemberIds();
          renderV3();
        };
      });
      root.querySelectorAll(".v3-lf-custom-share").forEach(function (inp) {
        inp.oninput = function () {
          V3.ledgerForm.customShares = V3.ledgerForm.customShares || {};
          V3.ledgerForm.customShares[inp.getAttribute("data-mid")] = inp.value;
        };
        inp.onblur = function () { renderV3(); };
      });
      var lfNote = root.querySelector("#v3LfNote");
      if (lfNote) lfNote.oninput = function () { V3.ledgerForm.note = lfNote.value; };
      var lfSubmit = root.querySelector("#v3LfSubmit");
      if (lfSubmit) lfSubmit.onclick = function () {
        var lf = V3.ledgerForm;
        var parsed = E.parseYuanToFenStrict(lf.amountYuan);
        if (!parsed.ok || parsed.fen <= 0) {
          V3.ledgerError = parsed.error || "请输入大于 0 的实际消费金额";
          renderV3();
          return;
        }
        var shares = null;
        if (lf.splitMode === "custom") {
          shares = {};
          var mIds = getMemberIds();
          for (var i = 0; i < mIds.length; i++) {
            var r = E.parseYuanToFenStrict((lf.customShares && lf.customShares[mIds[i]]) || "0");
            if (!r.ok) { V3.ledgerError = "成员 " + mIds[i] + " 分摊格式无效"; renderV3(); return; }
            shares[mIds[i]] = r.fen;
          }
        } else {
          shares = E.splitAmountByMemberIds(parsed.fen, lf.participants && lf.participants.length ? lf.participants : getMemberIds());
        }
        var payRes = recordPayment({
          paymentId: "pay_" + V3.tripId + "_" + Date.now() + "_" + Math.floor(Math.random() * 1000),
          visitId: lf.visitId || null,
          spotId: lf.spotId || null,
          spotName: lf.spotName || "消费",
          amountFen: parsed.fen,
          payerId: lf.payerId,
          shares: shares,
          settlementMode: lf.settlementMode
        });
        if (payRes.ok) {
          V3.ledgerForm = null;
          renderV3();
        }
      };
    }

    root.querySelectorAll(".v3-open-refund-btn").forEach(function (btn) {
      btn.onclick = function () {
        var rem = Number(btn.getAttribute("data-rem")) || 0;
        V3.ledgerForm = null;
        V3.txActionForm = {
          mode: "refund",
          refPaymentId: btn.getAttribute("data-pid"),
          origAmountFen: rem,
          visitId: btn.getAttribute("data-vid") || "",
          spotName: btn.getAttribute("data-name") || "消费",
          amountYuan: (rem / 100).toFixed(rem % 100 === 0 ? 0 : 2),
          markSettledAfterRefund: false
        };
        renderV3();
      };
    });
    root.querySelectorAll(".v3-open-correct-btn").forEach(function (btn) {
      btn.onclick = function () {
        var amt = Number(btn.getAttribute("data-amt")) || 0;
        V3.ledgerForm = null;
        V3.txActionForm = {
          mode: "correct",
          refPaymentId: btn.getAttribute("data-pid"),
          origAmountFen: amt,
          payerId: btn.getAttribute("data-payer") || getMemberIds()[0] || "A",
          spotName: btn.getAttribute("data-name") || "消费",
          amountYuan: (amt / 100).toFixed(amt % 100 === 0 ? 0 : 2)
        };
        renderV3();
      };
    });
    var cancelAf = root.querySelector("#v3CancelTxAction");
    if (cancelAf) cancelAf.onclick = function () { V3.txActionForm = null; renderV3(); };
    if (V3.txActionForm) {
      var afRefSubmit = root.querySelector("#v3AfRefundSubmit");
      if (afRefSubmit) afRefSubmit.onclick = function () {
        var yuanInp = root.querySelector("#v3AfRefundYuan");
        var settleCb = root.querySelector("#v3AfMarkSettled");
        var parsed = E.parseYuanToFenStrict(yuanInp ? yuanInp.value : "");
        if (!parsed.ok || parsed.fen <= 0) { V3.ledgerError = parsed.error || "退款金额必须大于 0"; renderV3(); return; }
        var af = V3.txActionForm;
        var res = recordRefund({
          refundId: "ref_" + af.refPaymentId + "_" + Date.now(),
          refPaymentId: af.refPaymentId,
          amountFen: parsed.fen
        });
        if (res.ok) {
          if (settleCb && settleCb.checked && af.visitId && V3.expenseLedger) {
            V3.expenseLedger.settledVisits = V3.expenseLedger.settledVisits || {};
            V3.expenseLedger.settledVisits[af.visitId] = true;
            recomputeSpentLedger();
            if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
            saveDraft();
          }
          V3.txActionForm = null;
          renderV3();
        }
      };
      var afCorSubmit = root.querySelector("#v3AfCorrectSubmit");
      if (afCorSubmit) afCorSubmit.onclick = function () {
        var yuanInp = root.querySelector("#v3AfCorrectYuan");
        var payerSel = root.querySelector("#v3AfCorrectPayer");
        var parsed = E.parseYuanToFenStrict(yuanInp ? yuanInp.value : "");
        if (!parsed.ok || parsed.fen <= 0) { V3.ledgerError = parsed.error || "更正后金额必须大于 0"; renderV3(); return; }
        var af = V3.txActionForm;
        var res = correctPayment({
          correctionId: "cor_" + af.refPaymentId + "_" + Date.now(),
          refPaymentId: af.refPaymentId,
          newAmountFen: parsed.fen,
          newPayerId: payerSel ? payerSel.value : af.payerId
        });
        if (res.ok) {
          V3.txActionForm = null;
          renderV3();
        }
      };
    }

    var ledgerBack = root.querySelector("#v3LedgerBackBtn");
    if (ledgerBack) ledgerBack.onclick = function () {
      V3.step = V3.finalRoute ? "result" : "input";
      renderV3();
    };
    var openGuardBtn = root.querySelector("#v3OpenGuardianBtn");
    if (openGuardBtn) openGuardBtn.onclick = function () {
      if (window.Lumina36Boot && typeof window.Lumina36Boot.openEntry === "function") {
        window.Lumina36Boot.openEntry("v34_guardian");
      }
    };
    var openRouteBtn = root.querySelector("#v3OpenRouteTrafficBtn");
    if (openRouteBtn) openRouteBtn.onclick = function () {
      if (window.Lumina36Boot && typeof window.Lumina36Boot.openEntry === "function") {
        window.Lumina36Boot.openEntry("v33_matrix");
      }
    };
    var finishBtn = root.querySelector("#v3FinishTripBtn");
    if (finishBtn) finishBtn.onclick = function () {
      window.LuminaV3UI.finishCurrentTrip();
      if (window.Lumina36Boot && typeof window.Lumina36Boot.openEntry === "function") {
        window.Lumina36Boot.openEntry("v37_history");
      }
    };
    var confLeg = root.querySelector("#v3ConfirmLegacyBtn");
    if (confLeg) confLeg.onclick = function () { resolveLegacySpent("confirm"); };
    var clrLeg = root.querySelector("#v3ClearLegacyBtn");
    if (clrLeg) clrLeg.onclick = function () { resolveLegacySpent("clear"); };

    var early30 = root.querySelector("#v3Early30Btn");
    if (early30) early30.onclick = triggerEarlyReturn30;
    var projBtn = root.querySelector("#v3ProjectMapBtn");
    if (projBtn) projBtn.onclick = function () { projectToMainMap(V3.finalRoute); };
    var shareBtn = root.querySelector("#v3ShareBtn");
    if (shareBtn) shareBtn.onclick = shareDesensitized;
    var reAns = root.querySelector("#v3ReAnswerBtn");
    if (reAns) reAns.onclick = function () { V3.step = "decide"; renderV3(); };

    root.querySelectorAll(".v3-fight-btn").forEach(function (btn) {
      btn.onclick = function () {
        triggerFight(btn.getAttribute("data-mid"), btn.getAttribute("data-tag"));
      };
    });
    var adoptBtn = root.querySelector("#v3AdoptFight");
    if (adoptBtn) adoptBtn.onclick = adoptFightRoute;
  }

  window.LuminaV3UI = {
    open: function (startStep) {
      V3.open = true;
      V3.step = startStep || "input";
      notifyNativeChromeHidden(true);
      renderV3();
    },
    continueTrip: function () {
      V3.open = true;
      V3.step = V3.finalRoute ? "result" : "input";
      notifyNativeChromeHidden(true);
      renderV3();
    },
    openLedger: function (stopIdx) {
      V3.open = true;
      V3.step = "ledger";
      if (typeof stopIdx === "number") openLedgerFormForStop(stopIdx);
      notifyNativeChromeHidden(true);
      renderV3();
    },
    close: function () {
      cancelActiveRequest("closed");
      V3.open = false;
      notifyNativeChromeHidden(false);
      renderV3();
    },
    listTrips: function () {
      try {
        if (typeof localStorage === "undefined") return [];
        var raw = localStorage.getItem(TRIPS_INDEX_KEY);
        var list = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) list = [];
        if (!list.length && localStorage.getItem(DRAFT_STORAGE_KEY)) {
          loadDraft();
          saveDraft(false);
          raw = localStorage.getItem(TRIPS_INDEX_KEY);
          list = raw ? JSON.parse(raw) : [];
        }
        return Array.isArray(list) ? list : [];
      } catch (e) { return []; }
    },
    createNewTrip: function (title) {
      saveDraft(false);
      V3.tripId = "trip_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
      V3.tripTitle = String(title || "清远新行程").trim().slice(0, 32) || "清远新行程";
      V3.tripStatus = "active";
      V3.visitSeq = 0;
      V3.routeRevision = 0;
      V3.matrixVersion = 0;
      V3.ledgerRevision = 0;
      V3.progressRevision = 0;
      V3.facts = [];
      V3.questions = [];
      V3.missing = [];
      V3.dismissedMissing = [];
      V3.answeredMap = {};
      V3.skippedIds = {};
      V3.decision = null;
      V3.finalRoute = null;
      V3.finalCtx = null;
      V3.routeStale = false;
      V3.edgeOverrides = {};
      V3.plannedVisitIds = [];
      V3.visitIdBySpotId = {};
      V3.plannedStays = {};
      V3.appliedDelays = [];
      V3.adoptedProposalIds = {};
      V3.completedStops = [];
      V3.expenseLedger = E.createEmptyLedger(V3.tripId);
      V3.history = [];
      V3.ledgerForm = null;
      V3.txActionForm = null;
      recomputeSpentLedger();
      saveDraft(false);
      return { ok: true, tripId: V3.tripId };
    },
    switchTrip: function (tripId) {
      if (!tripId) return { ok: false };
      saveDraft(false);
      try {
        var raw = localStorage.getItem(TRIP_ITEM_PREFIX + tripId);
        if (!raw) return { ok: false, error: "行程不存在" };
        localStorage.setItem(DRAFT_STORAGE_KEY, raw);
        loadDraft();
        renderV3();
        return { ok: true, tripId: V3.tripId };
      } catch (e) { return { ok: false }; }
    },
    renameTrip: function (tripId, newTitle) {
      var clean = String(newTitle || "").trim().slice(0, 32);
      if (!clean) return { ok: false };
      if (tripId === V3.tripId) {
        V3.tripTitle = clean;
        saveDraft(false);
        return { ok: true };
      }
      try {
        var raw = localStorage.getItem(TRIP_ITEM_PREFIX + tripId);
        if (raw) {
          var d = JSON.parse(raw);
          d.tripTitle = clean;
          localStorage.setItem(TRIP_ITEM_PREFIX + tripId, JSON.stringify(d));
        }
        var idx = window.LuminaV3UI.listTrips();
        idx.forEach(function (it) { if (it.tripId === tripId) it.tripTitle = clean; });
        localStorage.setItem(TRIPS_INDEX_KEY, JSON.stringify(idx));
        return { ok: true };
      } catch (e) { return { ok: false }; }
    },
    /* 按此路线再来一次：创建全新 tripId，保留路线与成员，绝不复制旧支付与已完成状态 */
    cloneTripForReplay: function (sourceTripId) {
      var targetId = sourceTripId || V3.tripId;
      var src = null;
      try {
        var raw = targetId === V3.tripId ? localStorage.getItem(DRAFT_STORAGE_KEY) : localStorage.getItem(TRIP_ITEM_PREFIX + targetId);
        if (raw) src = JSON.parse(raw);
      } catch (e) { }
      var res = window.LuminaV3UI.createNewTrip((src && src.tripTitle ? src.tripTitle : V3.tripTitle) + "（再来一次）");
      if (src) {
        if (Array.isArray(src.members) && src.members.length) V3.members = JSON.parse(JSON.stringify(src.members));
        if (Array.isArray(src.facts)) V3.facts = JSON.parse(JSON.stringify(src.facts));
        if (typeof src.startMin === "number") V3.startMin = src.startMin;
        if (src.finalRoute && Array.isArray(src.finalRoute.seqIds) && src.finalRoute.seqIds.length) {
          V3.finalCtx = buildSolverCtx();
          var ev = E.evaluateRoute(src.finalRoute.seqIds, V3.finalCtx);
          if (ev && ev.status === "feasible") {
            V3.finalRoute = ev;
            ensureVisitIdsForSeq(ev.seqIds);
            V3.routeRevision = 1;
          }
        }
        saveDraft(false);
      }
      return res;
    },
    finishCurrentTrip: function () {
      V3.tripStatus = "finished";
      saveDraft(false);
      try {
        if (window.Lumina36 && window.Lumina36.v35review && V3.finalRoute) {
          var acct = readSharedAuthToken() ? ("acct_" + readSharedAuthToken().slice(0, 8)) : "guest";
          var revStore = window.Lumina36.v35review.createTripReviewStore({ storage: localStorage, userId: acct });
          var snap = window.LuminaV3UI.getFinalRouteSnapshot();
          revStore.recordFinal(V3.tripId, snap);
        }
      } catch (e) { }
      notifyTripAdopted({ type: "trip_finished", tripId: V3.tripId, routeRevision: V3.routeRevision });
      renderV3();
      return { ok: true, tripId: V3.tripId };
    },
    setTransportMode: function (mode) {
      if (mode !== "drive" && mode !== "walk") return { ok: false };
      if (V3.transportMode === mode) return { ok: true, mode: mode };
      V3.transportMode = mode;
      V3.matrixVersion += 1;
      V3.routeStale = true;
      if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
      saveDraft(false);
      renderV3();
      return { ok: true, mode: mode, matrixVersion: V3.matrixVersion };
    },
    /* 接收房间权威已发布路线快照（保留本机私人账本，绝不覆盖私人支出） */
    applyRoomAuthoritativeRoute: function (pubSnap) {
      if (!pubSnap || !Array.isArray(pubSnap.routeSpotIds) || !pubSnap.routeSpotIds.length) {
        return { ok: false, error: "房间暂无可同步的权威路线" };
      }
      if (typeof pubSnap.startMin === "number") V3.startMin = pubSnap.startMin;
      V3.plannedStays = pubSnap.plannedStays ? JSON.parse(JSON.stringify(pubSnap.plannedStays)) : {};
      V3.appliedDelays = Array.isArray(pubSnap.appliedDelays) ? JSON.parse(JSON.stringify(pubSnap.appliedDelays)) : [];
      var ctx = buildSolverCtx();
      var ev = E.evaluateTripCandidate(pubSnap.routeSpotIds, ctx, {
        plannedStays: V3.plannedStays,
        appliedDelays: V3.appliedDelays
      });
      if (ev && ev.status === "feasible") {
        V3.finalRoute = ev;
      } else {
        // 若对端本地缺少部分点位坐标，仍按权威快照构建可浏览时间轴
        V3.finalRoute = {
          status: "feasible",
          routeKey: pubSnap.routeSpotIds.join("|"),
          seqIds: pubSnap.routeSpotIds.slice(),
          plannedStays: V3.plannedStays,
          appliedDelays: V3.appliedDelays,
          timeline: Array.isArray(pubSnap.timeline) ? JSON.parse(JSON.stringify(pubSnap.timeline)) : [],
          returnMin: pubSnap.expectedReturnMin,
          returnBufferMin: typeof pubSnap.returnBufferMin === "number" ? pubSnap.returnBufferMin : 5,
          spentTotalFen: V3.spentTotalFen || 0,
          totalGroupCostFen: V3.spentTotalFen || 0,
          costUnknown: false
        };
      }
      V3.finalCtx = ctx;
      V3.routeStale = false;
      if (typeof pubSnap.routeRevision === "number") V3.routeRevision = Math.max(V3.routeRevision, pubSnap.routeRevision);
      saveDraft(false);
      renderV3();
      return { ok: true, routeRevision: V3.routeRevision };
    },
    getState: function () { return V3; },
    runParse: runParse,
    runClarify: runClarify,
    evaluateDecisionLoop: evaluateDecisionLoop,
    verifyFinalRoute: verifyFinalRoute,
    chooseOption: chooseOption,
    changeAnswer: changeAnswer,
    skipQuestion: skipQuestion,
    dismissMissingItem: dismissMissingItem,
    supplementGroupBudgetYuan: supplementGroupBudgetYuan,
    updateFactValue: updateFactValue,
    shareDesensitized: shareDesensitized,
    setStartMin: setStartMin,
    markStopComplete: markStopComplete,
    toggleFirstStopDone: toggleFirstStopDone,
    recordPayment: recordPayment,
    recordRefund: recordRefund,
    correctPayment: correctPayment,
    resolveLegacySpent: resolveLegacySpent,
    triggerEarlyReturn30: triggerEarlyReturn30,
    recomputeSpentLedger: recomputeSpentLedger,
    projectToMainMap: projectToMainMap,
    undoLastStep: undoLastStep,
    saveDraft: saveDraft,
    loadDraft: loadDraft,
    markInputDirty: markInputDirty,
    cancelActiveRequest: cancelActiveRequest,
    hasSharedAuthToken: function () { return Boolean(readSharedAuthToken()); },
    /* v3.6.1：受控登录态读取（仅限受信任同源；供同行房间请求封装按需附加凭据） */
    getSharedAuthToken: function () { return readSharedAuthToken(); },
    /* v3.6 extensions 受控入口：扩展层经此提交用户已确认的成员原话，
     * 不允许扩展直接修改 getState() 返回值或模拟按钮点击。 */
    submitExternalMembers: function (members) {
      if (!Array.isArray(members) || members.length < 1 || members.length > 4) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "成员数量必须为 1..4", retryable: false } };
      }
      var cleaned = [];
      for (var i = 0; i < members.length; i++) {
        var m = members[i];
        if (!m || typeof m.id !== "string" || !m.id.trim() || typeof m.text !== "string" || !m.text.trim()) {
          return { ok: false, error: { code: "invalid_input", safeMessage: "第 " + (i + 1) + " 位成员 id/text 非法", retryable: false } };
        }
        var shortId = m.id.trim().slice(0, 4);
        cleaned.push({ id: shortId, name: shortId, text: m.text.slice(0, 2000) });
      }
      V3.members = cleaned;
      V3.facts = [];
      V3.questions = [];
      V3.answeredMap = {};
      V3.skippedIds = {};
      V3.decision = null;
      V3.finalRoute = null;
      V3.finalCtx = null;
      markInputDirty("external_submit");
      saveDraft(false);
      renderV3();
      return { ok: true };
    },
    /* v3.6 extensions 受控只读入口：结果页快照（守护模块据此提供「开始守护」）。
     * v3.6.1：白名单投影 + 深拷贝，不再暴露内部 finalRoute / finalCtx 引用。 */
    getFinalRouteSnapshot: function () {
      if (!V3.finalRoute) return null;
      var r = V3.finalRoute;
      var c = V3.finalCtx;
      return {
        route: JSON.parse(JSON.stringify({
          status: r.status,
          routeKey: r.routeKey,
          seqIds: r.seqIds,
          timeline: r.timeline,
          trafficMin: r.trafficMin,
          returnTravelMin: r.returnTravelMin,
          returnBufferMin: r.returnBufferMin,
          lastDepartMin: r.lastDepartMin,
          returnMin: r.returnMin,
          returnMarginMin: r.returnMarginMin,
          departMarginMin: r.departMarginMin,
          costFen: r.costFen,
          sharedCostFen: r.sharedCostFen,
          spentTotalFen: r.spentTotalFen,
          totalGroupCostFen: r.totalGroupCostFen,
          remainingGroupCostFen: r.remainingGroupCostFen,
          costUnknown: r.costUnknown === true,
          coverAvg: r.coverAvg,
          coverMin: r.coverMin,
          score: r.score
        })),
        ctx: c ? JSON.parse(JSON.stringify({
          spotsById: c.spotsById,
          edges: c.edges,
          meetingSpotId: c.meetingSpotId,
          candidateSpotIds: c.candidateSpotIds,
          usingSampleFallback: c.usingSampleFallback === true,
          startMin: c.startMin,
          returnByMin: c.returnByMin,
          returnBufferMin: c.returnBufferMin,
          groupBudgetTotalFen: c.groupBudgetTotalFen,
          spentTotalFen: c.spentTotalFen,
          paidBySpotId: c.paidBySpotId,
          paidByVisitId: c.paidByVisitId,
          settledByVisitId: c.settledByVisitId || {},
          plannedVisitIds: c.plannedVisitIds,
          visitIdBySpotId: c.visitIdBySpotId,
          plannedStays: c.plannedStays,
          appliedDelays: c.appliedDelays,
          unverifiedLegacySpentFen: c.unverifiedLegacySpentFen,
          missingItems: c.missingItems,
          dismissedMissing: c.dismissedMissing,
          members: c.members,
          completedStops: c.completedStops
        })) : null,
        verified: !V3.routeStale,
        tripId: V3.tripId,
        inputRevision: V3.inputRevision,
        routeRevision: V3.routeRevision,
        matrixVersion: V3.matrixVersion,
        ledgerRevision: V3.ledgerRevision,
        progressRevision: V3.progressRevision,
        plannedStays: JSON.parse(JSON.stringify(V3.plannedStays || {})),
        appliedDelays: JSON.parse(JSON.stringify(V3.appliedDelays || [])),
        startMin: V3.startMin,
        meetingName: V3.meetingName,
        meetingSpotId: c ? c.meetingSpotId : null
      };
    },
    unmarkStopComplete: unmarkStopComplete,
    setTripAdoptedListener: function (fn) {
      if (typeof fn === "function") tripAdoptedListeners.push(fn);
    },
    /* ---------------- v3.6.1 新增受控入口（扩展层专用，禁止直接写 getState()） ---------------- */
    /* 当前行程真实求解上下文快照（路网矩阵 / 守护面板使用；无正式路线也可读取） */
    getTripContextSnapshot: function () {
      var ctx = buildSolverCtx();
      return JSON.parse(JSON.stringify({
        tripId: V3.tripId,
        inputRevision: V3.inputRevision,
        routeRevision: V3.routeRevision,
        matrixVersion: V3.matrixVersion,
        ledgerRevision: V3.ledgerRevision,
        progressRevision: V3.progressRevision,
        meetingName: V3.meetingName,
        hasFinalRoute: Boolean(V3.finalRoute),
        routeStale: V3.routeStale === true,
        spotsById: ctx.spotsById,
        edges: ctx.edges,
        meetingSpotId: ctx.meetingSpotId,
        candidateSpotIds: ctx.candidateSpotIds,
        startMin: ctx.startMin,
        returnByMin: ctx.returnByMin,
        returnBufferMin: ctx.returnBufferMin,
        groupBudgetTotalFen: ctx.groupBudgetTotalFen,
        spentTotalFen: ctx.spentTotalFen,
        members: ctx.members,
        completedStops: ctx.completedStops,
        usingSampleFallback: ctx.usingSampleFallback === true
      }));
    },
    /* 人工修正一条真实有向边的耗时：更新 matrixVersion，关联路线过期并重新求解（失败原子回滚） */
    setEdgeOverride: function (fromId, toId, minutes) {
      var from = String(fromId == null ? "" : fromId);
      var to = String(toId == null ? "" : toId);
      if (!from || !to || from === to) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "路段起终点无效", retryable: false } };
      }
      var m = Number(minutes);
      if (!isFinite(m) || !Number.isInteger(m) || m < 1 || m > 600) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "耗时须为 1..600 的整数分钟", retryable: false } };
      }
      var ctx = buildSolverCtx();
      var key = from + "->" + to;
      if (!ctx.edges[key]) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "当前行程不存在该路段（仅允许修正真实有向边）", retryable: false } };
      }
      var prevMinutes = ctx.edges[key].minutes;
      V3.edgeOverrides = V3.edgeOverrides || {};
      if (V3.edgeOverrides[key] && V3.edgeOverrides[key].minutes === Math.round(m)) {
        return { ok: true, idempotent: true, matrixVersion: V3.matrixVersion, edge: { key: key, minutes: Math.round(m) } };
      }
      var snap = snapshotPersistableState();
      V3.edgeOverrides[key] = { minutes: Math.round(m), updatedAt: new Date().toISOString() };
      V3.matrixVersion += 1;
      V3.routeStale = true;
      if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
      try {
        saveDraft(true);
      } catch (err) {
        restorePersistableState(snap);
        return { ok: false, error: { code: "storage_failed", safeMessage: "保存路网修正失败，已回滚", retryable: true } };
      }
      renderV3();
      return { ok: true, matrixVersion: V3.matrixVersion, edge: { key: key, minutes: Math.round(m), previousMinutes: prevMinutes } };
    },
    /* 撤销人工边修正（反向边不受影响；撤销后同样触发重算） */
    clearEdgeOverride: function (fromId, toId) {
      var key = String(fromId == null ? "" : fromId) + "->" + String(toId == null ? "" : toId);
      if (!V3.edgeOverrides || !V3.edgeOverrides[key]) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "该路段没有人工修正", retryable: false } };
      }
      var snap = snapshotPersistableState();
      delete V3.edgeOverrides[key];
      V3.matrixVersion += 1;
      V3.routeStale = true;
      if (V3.finalRoute) verifyFinalRoute(V3.finalRoute);
      try {
        saveDraft(true);
      } catch (err) {
        restorePersistableState(snap);
        return { ok: false, error: { code: "storage_failed", safeMessage: "撤销路网修正保存失败，已回滚", retryable: true } };
      }
      renderV3();
      return { ok: true, matrixVersion: V3.matrixVersion };
    },
    /* 守护调整建议正式采纳：校验 6 维版本向量 + 统一候选求值 + 原子落盘（失败完整回滚，成功后通知） */
    adoptGuardianProposal: function (proposal) {
      if (!proposal || typeof proposal !== "object" || !proposal.proposalId) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "建议无效（缺少 proposalId）", retryable: false } };
      }
      V3.adoptedProposalIds = V3.adoptedProposalIds || {};
      if (V3.adoptedProposalIds[proposal.proposalId]) {
        return { ok: true, idempotent: true, routeRevision: V3.routeRevision };
      }
      if (!Array.isArray(proposal.routeSeq)) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "建议缺少调整后站序", retryable: false } };
      }
      if (proposal.expiresAt != null) {
        var expMs = typeof proposal.expiresAt === "number" ? proposal.expiresAt : Date.parse(proposal.expiresAt);
        if (isFinite(expMs) && expMs <= Date.now()) {
          return { ok: false, error: { code: "version_expired", safeMessage: "建议已过期，不可采用", retryable: false } };
        }
      }
      // 6 维版本与身份全量校验（任一变化即作废旧建议）
      if (proposal.tripId && proposal.tripId !== V3.tripId) {
        return { ok: false, error: { code: "version_conflict", safeMessage: "行程已切换，旧建议作废", retryable: false } };
      }
      if (typeof proposal.baseRevision === "number" && proposal.baseRevision !== V3.routeRevision) {
        return { ok: false, error: { code: "version_conflict", safeMessage: "行程版本已变化（建议基于 r" + proposal.baseRevision + "，当前 r" + V3.routeRevision + "），旧建议作废", retryable: false } };
      }
      if (typeof proposal.inputRevision === "number" && proposal.inputRevision !== V3.inputRevision) {
        return { ok: false, error: { code: "version_conflict", safeMessage: "需求或预算已变化，旧建议作废", retryable: false } };
      }
      if (proposal.matrixVersion != null && String(proposal.matrixVersion) !== String(V3.matrixVersion)) {
        return { ok: false, error: { code: "version_conflict", safeMessage: "路网耗时已变化，旧建议作废", retryable: false } };
      }
      if (typeof proposal.ledgerRevision === "number" && proposal.ledgerRevision !== V3.ledgerRevision) {
        return { ok: false, error: { code: "version_conflict", safeMessage: "费用账本已变化，旧建议作废", retryable: false } };
      }
      if (typeof proposal.progressRevision === "number" && proposal.progressRevision !== V3.progressRevision) {
        return { ok: false, error: { code: "version_conflict", safeMessage: "站点完成进度已变化，旧建议作废", retryable: false } };
      }
      if (!proposal.routeSeq.length) {
        return { ok: false, error: { code: "infeasible", safeMessage: "全部站点放弃后无可执行路线；请在结果页结束行程", retryable: false } };
      }

      var candStays = proposal.plannedStays || proposal.stays || {};
      var candDelays = proposal.appliedDelays || proposal.extraDelays || [];
      var ctx = buildSolverCtx();
      // 预览与正式采纳共用单一求值入口 E.evaluateTripCandidate（彻底消除停留时间与延误偏差）
      var ev = E.evaluateTripCandidate(proposal.routeSeq, ctx, {
        plannedStays: candStays,
        appliedDelays: candDelays
      });
      if (!ev || ev.status !== "feasible") {
        var code = ev && ev.status === "unknown_data" ? "missing_data" : "infeasible";
        var msg = ev && ev.reason ? ev.reason : "候选未通过当前硬约束复验";
        return { ok: false, error: { code: code, safeMessage: msg, retryable: false } };
      }
      if (ev.costUnknown) {
        return { ok: false, error: { code: "missing_data", safeMessage: "候选存在未知费用，请先在站点中核实价格，不静默放行", retryable: false } };
      }
      if (V3.finalRoute && routeSignature(ev) === routeSignature(V3.finalRoute)) {
        return { ok: false, error: { code: "no_op", safeMessage: "建议与当前正式路线完全一致，无需重复发布版本", retryable: false } };
      }

      // 原子事务：先拍完整快照 -> 写入新状态 -> 严格落盘 -> 落盘失败则完整回滚，绝不发成功通知
      var snap = snapshotPersistableState();
      pushHistory("采纳守护调整 " + proposal.proposalId);
      V3.adoptedProposalIds[proposal.proposalId] = true;
      V3.plannedStays = JSON.parse(JSON.stringify(ev.plannedStays || candStays));
      V3.appliedDelays = JSON.parse(JSON.stringify(ev.appliedDelays || candDelays));
      ensureVisitIdsForSeq(ev.seqIds);
      V3.finalRoute = ev;
      V3.finalCtx = buildSolverCtx();
      V3.routeStale = false;
      V3.routeRevision += 1;

      try {
        saveDraft(true);
      } catch (err) {
        restorePersistableState(snap);
        renderV3();
        return { ok: false, error: { code: "storage_failed", safeMessage: "本地保存失败，正式路线与版本已完整回滚", retryable: true } };
      }

      renderV3();
      var adoptedEvent = {
        proposalId: proposal.proposalId,
        tripId: V3.tripId,
        routeRevision: V3.routeRevision,
        inputRevision: V3.inputRevision,
        matrixVersion: V3.matrixVersion,
        ledgerRevision: V3.ledgerRevision,
        progressRevision: V3.progressRevision,
        route: JSON.parse(JSON.stringify(ev))
      };
      notifyTripAdopted(adoptedEvent);
      return { ok: true, routeRevision: V3.routeRevision, route: adoptedEvent.route };
    }
  };
})();
