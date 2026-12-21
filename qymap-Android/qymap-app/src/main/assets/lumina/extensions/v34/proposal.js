/* =====================================================================
 * Lumina 同行 v3.6.1-rc2 —— extensions/v34/proposal.js
 * 调整提案：缩短可选停留 / 更换未访问地点 / 直接返程。
 * 约束：
 *  - 预览与正式采纳共用单一求值入口 engine.evaluateTripCandidate（绝不各算一套）；
 *  - 不得缩短到最少停留以下，绝不修改地点固有 minStayMin；
 *  - 已发生行程、支付、硬禁忌和有效答案冻结；
 *  - 建议携带 6 维版本向量（tripId / baseRevision / inputRevision / matrixVersion /
 *    ledgerRevision / progressRevision）与 expiresAt；任一变化即作废。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./timeline.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v34proposal = factory(root.Lumina36.contracts, root.Lumina36.v34timeline);
  }
})(typeof self !== "undefined" ? self : this, function (C, Timeline) {
  "use strict";

  function estimateUnitCost(routeSeq, ctxRef) {
    var total = 0;
    var unknown = false;
    (routeSeq || []).forEach(function (sid) {
      var sp = ctxRef && ctxRef.spotsById && ctxRef.spotsById[sid];
      if (!sp || sp.costFen == null) { unknown = true; return; }
      total += sp.costFen;
    });
    return unknown ? null : total;
  }

  /**
   * 统一候选预览求值入口（供测试与 UI 预览复用）：
   * 优先直接调用 engine.evaluateTripCandidate，保证与正式采纳 100% 同源一致。
   */
  function evaluateCandidateDirect(params) {
    params = params || {};
    var routeSeq = Array.isArray(params.routeSeq) ? params.routeSeq.slice() : [];
    var engine = params.engine;
    var baseCtx = Object.assign({}, params.engineCtx || {});
    if (params.spotsById && !baseCtx.spotsById) baseCtx.spotsById = params.spotsById;
    if (params.edges && !baseCtx.edges) baseCtx.edges = params.edges;
    if (params.meetingSpotId != null && baseCtx.meetingSpotId == null) baseCtx.meetingSpotId = params.meetingSpotId;
    if (typeof params.startMin === "number" && baseCtx.startMin == null) baseCtx.startMin = params.startMin;
    if (typeof params.returnBufferMin === "number") baseCtx.returnBufferMin = params.returnBufferMin;
    var stays = params.plannedStays || params.stays || {};
    var delays = params.appliedDelays || params.extraDelays || [];

    if (engine && typeof engine.evaluateTripCandidate === "function") {
      var ev = engine.evaluateTripCandidate(routeSeq, baseCtx, {
        plannedStays: stays,
        appliedDelays: delays,
        returnBufferMin: params.returnBufferMin
      });
      if (!ev || ev.status !== "feasible") {
        return {
          ok: false,
          status: ev ? ev.status : "infeasible",
          reason: ev && ev.reason ? ev.reason : "候选未通过硬约束复验",
          hardCheck: false,
          eval: ev
        };
      }
      return {
        ok: true,
        status: "feasible",
        hardCheck: true,
        routeSeq: routeSeq,
        stays: Object.assign({}, ev.plannedStays || stays),
        plannedStays: Object.assign({}, ev.plannedStays || stays),
        appliedDelays: (ev.appliedDelays || delays).slice(),
        expectedReturnMin: ev.returnMin,
        totalGroupCostFen: ev.totalGroupCostFen,
        remainingGroupCostFen: ev.remainingGroupCostFen,
        costFen: ev.costUnknown ? null : estimateUnitCost(routeSeq, baseCtx),
        eval: ev
      };
    }

    // 仅当未注入旧引擎时降级为时间线估算并明确标记 unknown_data
    var tl = Timeline.computeTimeline({
      routeSeq: routeSeq,
      meetingSpotId: baseCtx.meetingSpotId,
      edges: baseCtx.edges,
      stays: stays,
      startMin: baseCtx.startMin,
      extraDelays: delays
    });
    if (!tl.ok) return { ok: false, status: "unknown_data", reason: tl.error && tl.error.safeMessage, hardCheck: false };
    var buf = typeof baseCtx.returnBufferMin === "number" ? baseCtx.returnBufferMin : 0;
    return {
      ok: true,
      status: "unknown_data",
      hardCheck: "unknown_data",
      routeSeq: routeSeq,
      stays: Object.assign({}, stays),
      plannedStays: Object.assign({}, stays),
      appliedDelays: delays.slice(),
      expectedReturnMin: tl.expectedReturnMin + (routeSeq.length ? buf : 0),
      totalGroupCostFen: null,
      costFen: estimateUnitCost(routeSeq, baseCtx)
    };
  }

  function createProposalEngine(options) {
    options = options || {};
    var rng = options.rng || Math.random;
    var nowIso = options.now || function () { return new Date().toISOString(); };
    var engine = options.engine;

    function generate(tripParams, ctx, delayEdgeKey, delayMin, budget) {
      var proposals = [];
      var seq = tripParams.routeSeq || [];
      var stays = tripParams.stays || tripParams.plannedStays || {};
      var minStays = tripParams.minStays || {};

      var frozen = {};
      (tripParams.frozenVisitIds || []).forEach(function (id) { frozen[id] = true; });

      var withDelay = Array.isArray(tripParams.extraDelays) && tripParams.extraDelays.length
        ? tripParams.extraDelays.slice()
        : (delayEdgeKey && delayMin > 0 ? [{ eventId: "delay_" + delayEdgeKey + "_" + delayMin, edgeKey: delayEdgeKey, delayMin: delayMin, delayKey: delayEdgeKey }] : []);

      function evaluateCandidate(routeSeq, candStays, label, kind, lossNote) {
        var res = evaluateCandidateDirect({
          routeSeq: routeSeq,
          engine: engine,
          engineCtx: Object.assign({}, ctx, {
            lockedStopIds: routeSeq.length ? routeSeq : [],
            meetingSpotId: tripParams.meetingSpotId != null ? tripParams.meetingSpotId : ctx.meetingSpotId,
            startMin: typeof tripParams.startMin === "number" ? tripParams.startMin : ctx.startMin
          }),
          stays: candStays,
          appliedDelays: withDelay,
          returnBufferMin: typeof tripParams.returnBufferMin === "number" ? tripParams.returnBufferMin : ctx.returnBufferMin
        });
        if (!res.ok) return null;
        return {
          kind: kind,
          strategy: kind,
          label: label,
          routeSeq: routeSeq.slice(),
          stays: Object.assign({}, res.plannedStays || candStays),
          plannedStays: Object.assign({}, res.plannedStays || candStays),
          appliedDelays: withDelay.slice(),
          expectedReturnMin: res.expectedReturnMin,
          hardCheck: res.hardCheck,
          costFen: res.costFen,
          totalGroupCostFen: res.totalGroupCostFen,
          lossNote: lossNote || null
        };
      }

      /* 候选 1A：单站缩短可选停留（不低于 minStay） */
      seq.forEach(function (sid) {
        if (frozen[sid]) return;
        var cur = stays[sid];
        var minS = minStays[sid] != null ? minStays[sid] : 0;
        if (typeof cur !== "number" || cur <= minS) return;
        var reduced = Math.max(minS, cur - Math.max(5, Math.ceil((cur - minS) / 2)));
        if (reduced >= cur) return;
        var newStays = Object.assign({}, stays);
        newStays[sid] = reduced;
        var cand = evaluateCandidate(seq, newStays, "缩短「" + sid + "」停留 " + (cur - reduced) + " 分钟", "shorten_stay",
          "损失：该站自由活动时间减少 " + (cur - reduced) + " 分钟");
        if (cand) proposals.push(cand);
      });

      /* 候选 1B：多站协同缩短停留（按可压缩余量比例压缩，绝不低于各自 minStay） */
      var unvisitedForShorten = seq.filter(function (sid) {
        if (frozen[sid]) return false;
        var cur = stays[sid];
        var minS = minStays[sid] != null ? minStays[sid] : 0;
        return typeof cur === "number" && cur > minS;
      });
      if (unvisitedForShorten.length >= 2) {
        var multiStays = Object.assign({}, stays);
        var totalCut = 0;
        unvisitedForShorten.forEach(function (sid) {
          var cur = stays[sid];
          var minS = minStays[sid] != null ? minStays[sid] : 0;
          var slack = cur - minS;
          var cut = Math.min(slack, Math.max(5, Math.ceil(slack * 0.75)));
          multiStays[sid] = cur - cut;
          totalCut += cut;
        });
        if (totalCut > 0) {
          var candMulti = evaluateCandidate(seq, multiStays, "多站协同缩短停留共 " + totalCut + " 分钟", "shorten_stay",
            "损失：各未完成站点自由活动时间共减少 " + totalCut + " 分钟");
          if (candMulti) proposals.push(candMulti);
        }
      }

      /* 候选 2：更换未访问地点（不动已完成/冻结项） */
      var unvisited = seq.filter(function (sid) { return !frozen[sid]; });
      if (unvisited.length > 1) {
        var replacementId = tripParams.replacementPool && tripParams.replacementPool.length
          ? tripParams.replacementPool[0] : null;
        if (replacementId && ctx.spotsById && ctx.spotsById[replacementId]) {
          var swapped = seq.map(function (sid) { return sid === unvisited[unvisited.length - 1] ? replacementId : sid; });
          var cand2 = evaluateCandidate(swapped, stays, "将「" + unvisited[unvisited.length - 1] + "」换为「" + replacementId + "」", "swap_spot", null);
          if (cand2) proposals.push(cand2);
        }
      }

      /* 候选 3：直接返程（去掉全部未访问站点） */
      var remaining = seq.filter(function (sid) { return !frozen[sid]; });
      if (remaining.length > 0) {
        var direct = seq.filter(function (sid) { return frozen[sid]; });
        var cand3 = evaluateCandidate(direct, stays, "放弃剩余站点，直接返程", "direct_return",
          "损失：放弃 " + remaining.length + " 个未访问站点");
        if (cand3) proposals.push(cand3);
      }

      if (!proposals.length) {
        return { ok: true, proposals: [], note: "无可行调整方案：如实提示，不强制凑数" };
      }

      var expiresAt = new Date(Date.parse(nowIso()) + 10 * 60 * 1000).toISOString();
      proposals.forEach(function (p) {
        p.proposalId = C.newId("prop", rng);
        p.tripId = tripParams.tripId || "trip_default";
        p.baseRevision = tripParams.baseRevision || 0;
        p.inputRevision = typeof tripParams.inputRevision === "number" ? tripParams.inputRevision : 0;
        p.matrixVersion = tripParams.matrixVersion != null ? tripParams.matrixVersion : 0;
        p.ledgerRevision = typeof tripParams.ledgerRevision === "number" ? tripParams.ledgerRevision : 0;
        p.progressRevision = typeof tripParams.progressRevision === "number" ? tripParams.progressRevision : 0;
        p.reason = delayEdgeKey ? ("路段 " + delayEdgeKey + " 延误 " + delayMin + " 分钟") : "行程动态调整";
        p.riskBefore = tripParams.riskBefore || null;
        p.expiresAt = expiresAt;
        p.budgetCheck = checkBudget(p, budget);
      });

      proposals.sort(function (a, b) { return a.expectedReturnMin - b.expectedReturnMin; });
      return { ok: true, proposals: proposals.slice(0, 3), expiresAt: expiresAt };
    }

    function checkBudget(proposal, budget) {
      if (!budget || typeof budget.groupBudgetTotalFen !== "number") {
        return { state: "unknown", note: "费用未知：需核对，不静默提额" };
      }
      if (proposal.costFen == null) {
        return { state: "unknown", note: "候选费用未知：需核对，不静默提额" };
      }
      var checkVal = proposal.costFen;
      if (checkVal > budget.groupBudgetTotalFen) {
        return { state: "exceeded", note: "候选费用 " + checkVal + " 分超出总预算 " + budget.groupBudgetTotalFen + " 分：明确拒绝" };
      }
      return { state: "within", costFen: checkVal };
    }

    /* 采纳前复验：6 维版本向量、硬约束、费用状态、过期 */
    function verifyForAdoption(proposal, currentRevisionOrState, budget, nowIsoFn) {
      var n = nowIsoFn || nowIso;
      if (!proposal || typeof proposal !== "object") {
        return { ok: false, error: C.err("invalid_input", "建议无效", false) };
      }
      if (proposal.expiresAt && Date.parse(proposal.expiresAt) <= Date.parse(n())) {
        return { ok: false, error: C.err("version_expired", "建议已过期，不可采用", false) };
      }
      if (typeof currentRevisionOrState === "number") {
        if (currentRevisionOrState !== proposal.baseRevision) {
          return { ok: false, error: C.err("version_conflict", "行程版本已变化（建议基于 r" + proposal.baseRevision + "，当前 r" + currentRevisionOrState + "），旧建议作废", false) };
        }
      } else if (currentRevisionOrState && typeof currentRevisionOrState === "object") {
        var st = currentRevisionOrState;
        if (proposal.tripId && st.tripId && proposal.tripId !== st.tripId) {
          return { ok: false, error: C.err("version_conflict", "行程已切换，旧建议作废", false) };
        }
        if (typeof st.routeRevision === "number" && typeof proposal.baseRevision === "number" && st.routeRevision !== proposal.baseRevision) {
          return { ok: false, error: C.err("version_conflict", "行程版本已变化，旧建议作废", false) };
        }
        if (typeof st.inputRevision === "number" && typeof proposal.inputRevision === "number" && st.inputRevision !== proposal.inputRevision) {
          return { ok: false, error: C.err("version_conflict", "需求或预算已变化，旧建议作废", false) };
        }
        if (st.matrixVersion != null && proposal.matrixVersion != null && String(st.matrixVersion) !== String(proposal.matrixVersion)) {
          return { ok: false, error: C.err("version_conflict", "路网耗时已变化，旧建议作废", false) };
        }
        if (typeof st.ledgerRevision === "number" && typeof proposal.ledgerRevision === "number" && st.ledgerRevision !== proposal.ledgerRevision) {
          return { ok: false, error: C.err("version_conflict", "费用账本已变化，旧建议作废", false) };
        }
        if (typeof st.progressRevision === "number" && typeof proposal.progressRevision === "number" && st.progressRevision !== proposal.progressRevision) {
          return { ok: false, error: C.err("version_conflict", "站点完成进度已变化，旧建议作废", false) };
        }
      }
      if (proposal.hardCheck !== true) {
        return { ok: false, error: C.err("infeasible", "建议未通过硬约束复验", false) };
      }
      var bc = checkBudget(proposal, budget);
      if (bc.state === "exceeded") {
        return { ok: false, error: C.err("infeasible", bc.note, false) };
      }
      if (bc.state === "unknown") {
        return { ok: false, error: C.err("missing_data", bc.note + "（请先核对费用）", false) };
      }
      return { ok: true, proposal: proposal };
    }

    return { generate: generate, verifyForAdoption: verifyForAdoption, evaluateCandidate: evaluateCandidateDirect };
  }

  function generateProposals(params) {
    params = params || {};
    var pe = createProposalEngine({ engine: params.engine });
    var firstDelay = Array.isArray(params.extraDelays) && params.extraDelays[0] ? params.extraDelays[0] : null;
    return pe.generate(params, params.engineCtx || {
      spotsById: params.spotsById,
      edges: params.edges,
      meetingSpotId: params.meetingSpotId,
      startMin: params.startMin,
      returnBufferMin: params.returnBufferMin
    }, firstDelay ? firstDelay.edgeKey : null, firstDelay ? firstDelay.delayMin : 0, params.budget);
  }

  return {
    createProposalEngine: createProposalEngine,
    evaluateCandidate: evaluateCandidateDirect,
    generateProposals: generateProposals
  };
});
