/* =====================================================================
 * Lumina 同行 v3.0 —— 「只问一句」多人出行决策核心算法引擎
 *
 * 设计边界：
 * 1. 大模型仅做自然语言语义提取与结构化候选，严禁生成坐标、耗时、价格或最终路线。
 * 2. 本模块为纯确定性客户端求解与决策引擎（UMD：浏览器/WebView + Node.js 单一实现）。
 * 3. 核心能力：
 *    - 稳定业务 ID（spotId / meetingSpotId / lockedStopIds）与数组索引解耦
 *    - 缺失边/缺失属性严格区分「数据不足（unknown_data）」与「确定无解（infeasible）」
 *    - 「只问一句」多情景模拟与问题排序（可行性分歧 > 无共同路线 > 保守选择最小最大遗憾）
 *    - 无影响不打断（可配置遗憾阈值，默认 0.03）
 *    - 多人偏好公平覆盖计算、「替谁争取一站」、动态重排与版本撤销
 *    - 本地规则解析器 + 云端 AI 响应严格证据校验器
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LuminaV3Engine = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var DEFAULT_RETURN_BUFFER_MIN = 5;
  var DEFAULT_REGRET_THRESHOLD = 0.03;
  var MAX_CANDIDATE_SPOTS = 8;
  var DEFAULT_MAX_COMBINATIONS = 64;
  var DEFAULT_MAX_COMPUTE_MS = 2500;

  var ALLOWED_FACT_FIELDS = {
    excludedTag: true,
    softExcludedTag: true,
    preferTag: true,
    returnByMin: true,
    departLastByMin: true,
    startMin: true,
    budgetPerPersonFen: true,
    budgetTotalFen: true,
    lowWalking: true
  };

  var ALLOWED_TAGS = {
    "爬山": true, "漂流": true, "游泳": true, "逛街": true,
    "江景": true, "拍照": true, "摄影": true, "咖啡": true,
    "美食": true, "散步": true, "亲子": true, "温泉": true,
    "人文": true, "公园": true, "夜景": true, "少走": true
  };

  function isValidFieldValue(field, value) {
    if (field === "returnByMin" || field === "departLastByMin" || field === "startMin") {
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1439;
    }
    if (field === "budgetPerPersonFen" || field === "budgetTotalFen") {
      return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10000000;
    }
    if (field === "excludedTag" || field === "softExcludedTag" || field === "preferTag") {
      return typeof value === "string" && Boolean(ALLOWED_TAGS[value]);
    }
    if (field === "lowWalking") {
      return typeof value === "boolean";
    }
    return false;
  }

  function formatOptionLabel(field, value) {
    if (field === "departLastByMin") return min2hm(value) + " 离开最后一站";
    if (field === "returnByMin") return min2hm(value) + " 已回到集合点";
    if (field === "startMin") return min2hm(value) + " 出发";
    if (field === "budgetPerPersonFen") return "人均上限 " + fen2yuan(value);
    if (field === "budgetTotalFen") return "全组总预算 " + fen2yuan(value);
    if (field === "excludedTag") return "严格不去「" + value + "」";
    if (field === "softExcludedTag") return "尽量避开「" + value + "」";
    if (field === "preferTag") return "希望包含「" + value + "」";
    if (field === "lowWalking") return value ? "尽量少走路" : "步行无限制";
    return String(value);
  }

  function min2hm(m) {
    if (typeof m !== "number" || !isFinite(m)) return "待核实";
    var mm = Math.max(0, Math.round(m));
    var h = Math.floor(mm / 60) % 24;
    var r = mm % 60;
    return (h < 10 ? "0" : "") + h + ":" + (r < 10 ? "0" : "") + r;
  }

  function fen2yuan(fen) {
    if (typeof fen !== "number" || !isFinite(fen)) return "待核实";
    return "¥" + (fen / 100).toFixed(fen % 100 === 0 ? 0 : (fen % 10 === 0 ? 1 : 2));
  }

  /**
   * 精确十进制字符串转整数分（杜绝浮点乘 100 精度漂移，如 "19.99" -> 1999）：
   * 仅接受非负整数或最多两位小数的十进制字符串/有限数；拒绝负数、超过两位小数及科学计数法。
   */
  function parseYuanToFenStrict(raw) {
    if (raw == null) return { ok: false, error: "金额不能为空" };
    var s = typeof raw === "number" ? (isFinite(raw) ? String(raw) : "") : String(raw).trim();
    if (!s || !/^\d+(?:\.(\d{1,2}))?$/.test(s)) {
      return { ok: false, error: "金额格式无效（仅支持非负数且最多两位小数）" };
    }
    var parts = s.split(".");
    var yuan = parseInt(parts[0], 10);
    var frac = parts.length > 1 ? (parts[1].length === 1 ? parseInt(parts[1], 10) * 10 : parseInt(parts[1], 10)) : 0;
    var fen = yuan * 100 + frac;
    if (!Number.isSafeInteger(fen) || fen < 0 || fen > 100000000) {
      return { ok: false, error: "金额超出安全整数范围" };
    }
    return { ok: true, fen: fen };
  }

  /**
   * 精确整数分分摊（B04）：将 sharedFen 分给 memberCount 人，余数逐 1 分分配给前 r 人，
   * 保证 sum(shares) === sharedFen 严格守恒。
   */
  function splitSharedCostExact(sharedFen, memberCount) {
    var n = Math.max(1, Math.floor(memberCount || 1));
    var total = (typeof sharedFen === "number" && isFinite(sharedFen) && sharedFen > 0) ? Math.round(sharedFen) : 0;
    var base = Math.floor(total / n);
    var rem = total % n;
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push(base + (i < rem ? 1 : 0));
    }
    return out;
  }

  /* -------------------------------------------------------------------
   * rc3 独立费用账本核心纯函数（B01 / B02 / B03）：
   * 全部采用整数分；余分按稳定成员 ID 字典序分配；严格区分垫付人(payerId)与承担人(shares)
   * ------------------------------------------------------------------- */
  function splitAmountByMemberIds(amountFen, memberIds) {
    var ids = (Array.isArray(memberIds) ? memberIds.map(String) : []).slice().sort();
    if (!ids.length) return {};
    var total = (typeof amountFen === "number" && Number.isInteger(amountFen) && amountFen >= 0) ? amountFen : 0;
    var base = Math.floor(total / ids.length);
    var rem = total % ids.length;
    var shares = {};
    for (var i = 0; i < ids.length; i++) {
      shares[ids[i]] = base + (i < rem ? 1 : 0);
    }
    return shares;
  }

  function createEmptyLedger(tripId) {
    return {
      version: 3,
      tripId: String(tripId || "trip_default"),
      transactions: [],
      settledVisits: {},
      unverifiedLegacySpentFen: null,
      legacySnapshot: null
    };
  }

  function canonicalSharesJson(shares) {
    var out = {};
    Object.keys(shares || {}).sort().forEach(function (k) { out[k] = shares[k]; });
    return JSON.stringify(out);
  }

  function sameTransactionPayload(existing, candidate) {
    return existing.type === candidate.type &&
      String(existing.visitId || "") === String(candidate.visitId || "") &&
      String(existing.spotId || "") === String(candidate.spotId || "") &&
      existing.amountFen === candidate.amountFen &&
      String(existing.payerId || "") === String(candidate.payerId || "") &&
      String(existing.refPaymentId || "") === String(candidate.refPaymentId || "") &&
      String(existing.settlementMode || "still_owed") === String(candidate.settlementMode || "still_owed") &&
      canonicalSharesJson(existing.shares) === canonicalSharesJson(candidate.shares);
  }

  function validateSharesMap(shares, expectedTotalFen) {
    if (!shares || typeof shares !== "object") return { ok: false, error: "分摊明细无效" };
    var sum = 0;
    var keys = Object.keys(shares);
    if (!keys.length) return { ok: false, error: "分摊成员不能为空" };
    for (var i = 0; i < keys.length; i++) {
      var v = shares[keys[i]];
      if (typeof v !== "number" || !isFinite(v) || !Number.isInteger(v) || v < 0) {
        return { ok: false, error: "分摊金额必须为非负整数分" };
      }
      sum += v;
    }
    if (sum !== expectedTotalFen) {
      return { ok: false, error: "分摊合计(" + sum + ")与交易总额(" + expectedTotalFen + ")不一致" };
    }
    return { ok: true, sum: sum };
  }

  function computeRemainingSharesForPayment(ledger, origTx) {
    var rem = {};
    var keys = Object.keys(origTx.shares || {}).sort();
    keys.forEach(function (mid) { rem[mid] = origTx.shares[mid] || 0; });
    (ledger.transactions || []).forEach(function (t) {
      if (t.type === "refund" && t.refPaymentId === origTx.paymentId) {
        Object.keys(t.shares || {}).forEach(function (mid) {
          rem[mid] = (rem[mid] || 0) - (t.shares[mid] || 0);
        });
      }
    });
    var total = 0;
    Object.keys(rem).forEach(function (mid) {
      if (rem[mid] < 0) rem[mid] = 0;
      total += rem[mid];
    });
    return { byMember: rem, totalFen: total, keys: keys };
  }

  function allocateRefundSharesByRemaining(amt, remByMember, origKeys) {
    var keys = origKeys.slice().sort();
    var totalRem = 0;
    keys.forEach(function (mid) { totalRem += (remByMember[mid] || 0); });
    var shares = {};
    if (amt === totalRem) {
      keys.forEach(function (mid) { shares[mid] = remByMember[mid] || 0; });
      return shares;
    }
    var allocated = 0;
    var items = keys.map(function (mid) {
      var cap = remByMember[mid] || 0;
      var raw = amt * cap;
      var base = totalRem > 0 ? Math.min(cap, Math.floor(raw / totalRem)) : 0;
      var frac = totalRem > 0 ? (raw % totalRem) : 0;
      shares[mid] = base;
      allocated += base;
      return { mid: mid, cap: cap, base: base, frac: frac };
    });
    var leftover = amt - allocated;
    // 最大余数法 + 剩余可退额度更大者优先 + 稳定成员 ID 字典序，严格受 cap 限制绝不透支出现负数
    items.sort(function (a, b) {
      if (b.frac !== a.frac) return b.frac - a.frac;
      var roomA = a.cap - a.base;
      var roomB = b.cap - b.base;
      if (roomB !== roomA) return roomB - roomA;
      return a.mid.localeCompare(b.mid);
    });
    while (leftover > 0) {
      var progressed = false;
      for (var i = 0; i < items.length && leftover > 0; i++) {
        if (shares[items[i].mid] < items[i].cap) {
          shares[items[i].mid] += 1;
          leftover -= 1;
          progressed = true;
        }
      }
      if (!progressed) break;
    }
    return shares;
  }

  function addLedgerPayment(ledger, params, memberIds) {
    if (!ledger || !Array.isArray(ledger.transactions)) return { ok: false, error: "账本未初始化" };
    params = params || {};
    var pid = String(params.paymentId || "").trim();
    if (!pid) return { ok: false, error: "缺少稳定支付幂等键 paymentId" };

    var amt = params.amountFen;
    if (typeof amt !== "number" || !isFinite(amt) || !Number.isInteger(amt) || amt < 0) {
      return { ok: false, error: "支付金额必须为非负整数分" };
    }
    var shares = params.shares ? cloneDeep(params.shares) : splitAmountByMemberIds(amt, memberIds);
    var sv = validateSharesMap(shares, amt);
    if (!sv.ok) return sv;

    var settlementMode = (params.settlementMode === "settled" || params.confirmedSettled === true) ? "settled" : "still_owed";
    var tx = {
      paymentId: pid,
      visitId: params.visitId ? String(params.visitId) : null,
      spotId: params.spotId ? String(params.spotId) : null,
      spotName: String(params.spotName || ""),
      type: "payment",
      amountFen: amt,
      payerId: String(params.payerId || (memberIds && memberIds[0]) || "A"),
      shares: shares,
      settlementMode: settlementMode,
      refPaymentId: null,
      createdAt: params.createdAt || new Date().toISOString()
    };

    var existing = ledger.transactions.filter(function (t) { return t.paymentId === pid; })[0];
    if (existing) {
      if (!sameTransactionPayload(existing, tx)) {
        return { ok: false, error: "同一操作 ID（" + pid + "）不可修改金额、付款人或分摊载荷" };
      }
      return { ok: true, idempotent: true, tx: existing };
    }

    ledger.transactions.push(tx);
    if (tx.visitId && settlementMode === "settled") {
      ledger.settledVisits = ledger.settledVisits || {};
      ledger.settledVisits[tx.visitId] = true;
    }
    return { ok: true, idempotent: false, tx: tx };
  }

  function addLedgerRefund(ledger, params, memberIds) {
    if (!ledger || !Array.isArray(ledger.transactions)) return { ok: false, error: "账本未初始化" };
    params = params || {};
    var rid = String(params.refundId || params.paymentId || "").trim();
    if (!rid) return { ok: false, error: "缺少退款幂等键 refundId" };

    var refId = String(params.refPaymentId || "").trim();
    var orig = ledger.transactions.filter(function (t) { return t.paymentId === refId && t.type === "payment"; })[0];
    if (!orig) return { ok: false, error: "未找到关联原支付记录：" + refId };

    var amt = params.amountFen;
    if (typeof amt !== "number" || !isFinite(amt) || !Number.isInteger(amt) || amt <= 0) {
      return { ok: false, error: "退款金额必须为正整数分" };
    }

    // 幂等检查：同 refundId 同载荷返回 idempotent，不同载荷直接拒绝
    var existing = ledger.transactions.filter(function (t) { return t.paymentId === rid; })[0];
    if (existing) {
      var candShares = params.shares ? cloneDeep(params.shares) : existing.shares;
      var probe = {
        type: "refund",
        visitId: orig.visitId,
        spotId: orig.spotId,
        amountFen: amt,
        payerId: orig.payerId,
        refPaymentId: refId,
        settlementMode: existing.settlementMode || "still_owed",
        shares: candShares
      };
      if (!sameTransactionPayload(existing, probe)) {
        return { ok: false, error: "同一退款 ID（" + rid + "）不可修改退款金额或分摊载荷" };
      }
      return { ok: true, idempotent: true, tx: existing };
    }

    var remState = computeRemainingSharesForPayment(ledger, orig);
    if (amt > remState.totalFen) {
      return { ok: false, error: "累计退款超过原实付金额" };
    }

    var shares;
    if (params.shares) {
      shares = cloneDeep(params.shares);
      var svCustom = validateSharesMap(shares, amt);
      if (!svCustom.ok) return svCustom;
      var sKeys = Object.keys(shares);
      for (var si = 0; si < sKeys.length; si++) {
        var mk = sKeys[si];
        var allowed = remState.byMember[mk] || 0;
        if (shares[mk] > allowed) {
          return { ok: false, error: "成员 " + mk + " 退款额(" + shares[mk] + "分)超过剩余可退份额(" + allowed + "分)" };
        }
      }
    } else {
      shares = allocateRefundSharesByRemaining(amt, remState.byMember, remState.keys);
    }
    var sv = validateSharesMap(shares, amt);
    if (!sv.ok) return sv;

    var tx = {
      paymentId: rid,
      visitId: orig.visitId,
      spotId: orig.spotId,
      spotName: orig.spotName,
      type: "refund",
      amountFen: amt,
      payerId: orig.payerId,
      shares: shares,
      settlementMode: "still_owed",
      refPaymentId: refId,
      createdAt: params.createdAt || new Date().toISOString()
    };
    ledger.transactions.push(tx);
    // 若该访问净实付退至 0，解除结清状态以便重新按未付核算
    if (orig.visitId && ledger.settledVisits && ledger.settledVisits[orig.visitId]) {
      var afterVisitNet = 0;
      ledger.transactions.forEach(function (t) {
        if (t.visitId === orig.visitId) afterVisitNet += (t.type === "refund" ? -1 : 1) * t.amountFen;
      });
      if (afterVisitNet <= 0) delete ledger.settledVisits[orig.visitId];
    }
    return { ok: true, idempotent: false, tx: tx };
  }

  function correctLedgerPayment(ledger, params, memberIds) {
    if (!ledger || !Array.isArray(ledger.transactions)) return { ok: false, error: "账本未初始化" };
    params = params || {};
    var cid = String(params.correctionId || "").trim();
    var refId = String(params.refPaymentId || "").trim();
    if (!cid || !refId) return { ok: false, error: "缺少更正 ID 或原支付 ID" };
    var orig = ledger.transactions.filter(function (t) { return t.paymentId === refId && t.type === "payment"; })[0];
    if (!orig) return { ok: false, error: "未找到待更正的原支付记录" };

    var remState = computeRemainingSharesForPayment(ledger, orig);
    var netLeft = remState.totalFen;
    var snapshot = cloneDeep(ledger.transactions);
    var settledSnapshot = cloneDeep(ledger.settledVisits || {});

    if (netLeft > 0) {
      var rRes = addLedgerRefund(ledger, { refundId: cid + "_rev", refPaymentId: refId, amountFen: netLeft }, memberIds);
      if (!rRes.ok) {
        ledger.transactions = snapshot;
        ledger.settledVisits = settledSnapshot;
        return rRes;
      }
    }
    var pRes = addLedgerPayment(ledger, {
      paymentId: cid + "_new",
      visitId: orig.visitId,
      spotId: orig.spotId,
      spotName: orig.spotName,
      amountFen: params.newAmountFen,
      payerId: params.newPayerId || orig.payerId,
      shares: params.newShares,
      settlementMode: params.settlementMode || orig.settlementMode || "still_owed"
    }, memberIds);
    if (!pRes.ok) {
      ledger.transactions = snapshot;
      ledger.settledVisits = settledSnapshot;
      return pRes;
    }
    return { ok: true, reversedFen: netLeft, newTx: pRes.tx };
  }

  function summarizeExpenseLedger(ledger, memberIds) {
    var ids = (Array.isArray(memberIds) ? memberIds.map(String) : []).slice().sort();
    var memberPaidNetFen = {};
    var memberFrontedNetFen = {};
    ids.forEach(function (id) { memberPaidNetFen[id] = 0; memberFrontedNetFen[id] = 0; });

    var paidNetTotalFen = 0;
    var paidByVisitId = {};
    var paidBySpotId = {};
    var settledByVisitId = {};
    var remainingByPaymentId = {};
    var txs = (ledger && Array.isArray(ledger.transactions)) ? ledger.transactions : [];

    txs.forEach(function (tx) {
      var sign = tx.type === "refund" ? -1 : 1;
      var delta = sign * tx.amountFen;
      paidNetTotalFen += delta;
      if (tx.payerId) {
        memberFrontedNetFen[tx.payerId] = (memberFrontedNetFen[tx.payerId] || 0) + delta;
      }
      Object.keys(tx.shares || {}).forEach(function (mid) {
        memberPaidNetFen[mid] = (memberPaidNetFen[mid] || 0) + sign * tx.shares[mid];
      });
      if (tx.visitId) paidByVisitId[tx.visitId] = (paidByVisitId[tx.visitId] || 0) + delta;
      if (tx.spotId) paidBySpotId[tx.spotId] = (paidBySpotId[tx.spotId] || 0) + delta;
      if (tx.type === "payment") {
        remainingByPaymentId[tx.paymentId] = (remainingByPaymentId[tx.paymentId] || 0) + tx.amountFen;
        if (tx.visitId && tx.settlementMode === "settled") settledByVisitId[tx.visitId] = true;
      } else if (tx.type === "refund" && tx.refPaymentId) {
        remainingByPaymentId[tx.refPaymentId] = Math.max(0, (remainingByPaymentId[tx.refPaymentId] || 0) - tx.amountFen);
      }
    });

    if (ledger && ledger.settledVisits && typeof ledger.settledVisits === "object") {
      Object.keys(ledger.settledVisits).forEach(function (vid) {
        if (ledger.settledVisits[vid] && (paidByVisitId[vid] || 0) > 0) settledByVisitId[vid] = true;
      });
    }
    Object.keys(settledByVisitId).forEach(function (vid) {
      if (!((paidByVisitId[vid] || 0) > 0)) delete settledByVisitId[vid];
    });

    return {
      paidNetTotalFen: paidNetTotalFen,
      memberPaidNetFen: memberPaidNetFen,
      memberFrontedNetFen: memberFrontedNetFen,
      paidByVisitId: paidByVisitId,
      paidBySpotId: paidBySpotId, // 仅供展示参考，严禁用于重复到访的预算抵扣！
      settledByVisitId: settledByVisitId,
      remainingByPaymentId: remainingByPaymentId,
      unverifiedLegacySpentFen: (ledger && typeof ledger.unverifiedLegacySpentFen === "number" && ledger.unverifiedLegacySpentFen > 0)
        ? ledger.unverifiedLegacySpentFen
        : 0
    };
  }

  function migrateLegacyDraftV3(rawDraft, memberIds) {
    if (!rawDraft || typeof rawDraft !== "object") {
      return { migrated: false, ledger: createEmptyLedger("trip_default"), completedStops: [] };
    }
    // 已经是 v3 结构：幂等返回，不重复迁移
    if (rawDraft.expenseLedger && rawDraft.expenseLedger.version === 3) {
      return {
        migrated: false,
        ledger: cloneDeep(rawDraft.expenseLedger),
        completedStops: Array.isArray(rawDraft.completedStops) ? cloneDeep(rawDraft.completedStops) : []
      };
    }
    var ledger = createEmptyLedger(rawDraft.tripId || "trip_migrated");
    ledger.legacySnapshot = cloneDeep(rawDraft);

    var completedSum = 0;
    var migratedStops = (Array.isArray(rawDraft.completedStops) ? rawDraft.completedStops : []).map(function (cs, idx) {
      if (typeof cs.actualTotalFen === "number" && isFinite(cs.actualTotalFen) && cs.actualTotalFen > 0) {
        completedSum += Math.round(cs.actualTotalFen);
      }
      return {
        visitId: cs.visitId || ("legacy_v_" + idx + "_" + String(cs.spotId || "stop")),
        spotId: String(cs.spotId || ""),
        name: String(cs.name || ""),
        arriveMin: cs.arriveMin,
        departMin: cs.departMin,
        paymentState: "unknown",
        estimatedTotalFen: typeof cs.actualTotalFen === "number" ? Math.round(cs.actualTotalFen) : null
      };
    });
    var legacySpent = (typeof rawDraft.spentTotalFen === "number" && isFinite(rawDraft.spentTotalFen) && rawDraft.spentTotalFen > 0)
      ? Math.round(rawDraft.spentTotalFen)
      : 0;
    var aggregateLegacy = Math.max(legacySpent, completedSum);
    // 严禁默认为 0、重复相加或伪造逐笔交易：标记为历史待核对金额
    if (aggregateLegacy > 0) {
      ledger.unverifiedLegacySpentFen = aggregateLegacy;
    }
    return {
      migrated: true,
      ledger: ledger,
      completedStops: migratedStops
    };
  }

  /**
   * 将 AI / 规则输出的 missing 条目分级：
   * 预算、时间、集合点、硬冲突归为 critical（阻断自动放行）；普通兴趣偏好归为 optional（不阻断）。
   */
  function classifyMissingItems(missingList) {
    return (Array.isArray(missingList) ? missingList : []).map(function (raw) {
      var text = String(raw || "").trim();
      if (!text) return null;
      if (/预算|费用|花|钱|元|budget/i.test(text)) return { text: text, severity: "critical", category: "budget" };
      if (/时间|几点|出发|返回|返程|时刻|time/i.test(text)) return { text: text, severity: "critical", category: "time" };
      if (/集合|地点|位置|地址|location|meeting/i.test(text)) return { text: text, severity: "critical", category: "location" };
      if (/冲突|禁忌|禁止|conflict/i.test(text)) return { text: text, severity: "critical", category: "conflict" };
      return { text: text, severity: "optional", category: "preference" };
    }).filter(Boolean);
  }

  function cloneDeep(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function edgeKey(fromId, toId) {
    return String(fromId) + "->" + String(toId);
  }

  function getEdge(edges, fromId, toId) {
    if (String(fromId) === String(toId)) {
      return { mode: "same", minutes: 0, source: "identity", updatedAt: null };
    }
    if (!edges || typeof edges !== "object") return null;
    var e = edges[edgeKey(fromId, toId)];
    if (!e || typeof e.minutes !== "number" || !isFinite(e.minutes) || e.minutes < 0) return null;
    return e;
  }

  /* -------------------------------------------------------------------
   * 1. 候选地点池筛选（稳定 spotId，最多 8 站，锁定项永不静默删除）
   * ------------------------------------------------------------------- */
  function selectCandidatePool(allSpots, opts) {
    opts = opts || {};
    var maxN = typeof opts.maxCandidates === "number" ? opts.maxCandidates : MAX_CANDIDATE_SPOTS;
    var meetingId = opts.meetingSpotId != null ? String(opts.meetingSpotId) : null;
    var lockedIds = Array.isArray(opts.lockedStopIds) ? opts.lockedStopIds.map(String) : [];
    var pinnedIds = Array.isArray(opts.pinnedSpotIds) ? opts.pinnedSpotIds.map(String) : [];
    var members = Array.isArray(opts.members) ? opts.members : [];

    var byId = {};
    var list = [];
    (allSpots || []).forEach(function (sp) {
      if (!sp || sp.spotId == null) return;
      var id = String(sp.spotId);
      if (byId[id]) return;
      byId[id] = sp;
      list.push(sp);
    });

    if (lockedIds.length > maxN) {
      return {
        ok: false,
        reason: "locked_exceeds_limit",
        message: "锁定地点数（" + lockedIds.length + "）超过单次求解上限（" + maxN + "），请先缩小锁定范围。",
        pool: []
      };
    }

    var selected = [];
    var seen = {};
    function tryAdd(id) {
      var sid = String(id);
      if (sid === meetingId || seen[sid] || !byId[sid]) return false;
      if (selected.length >= maxN) return false;
      seen[sid] = true;
      selected.push(byId[sid]);
      return true;
    }

    lockedIds.forEach(tryAdd);
    pinnedIds.forEach(tryAdd);

    // 硬禁忌过滤（不用于过滤已锁定项，锁定项的冲突留给评估器显式报错）
    var hardExcl = {};
    members.forEach(function (mb) {
      (mb.hardExcl || []).forEach(function (t) { hardExcl[t] = true; });
    });

    // 按成员偏好轮流补足，体现多人公平采样
    var memberQueues = members.map(function (mb) {
      var prefs = mb.prefs || [];
      return list.filter(function (sp) {
        var sid = String(sp.spotId);
        if (sid === meetingId || seen[sid]) return false;
        if ((sp.tags || []).some(function (t) { return hardExcl[t]; })) return false;
        return prefs.some(function (p) { return (sp.tags || []).indexOf(p) >= 0; });
      }).map(function (sp) { return String(sp.spotId); });
    });

    var progress = true;
    while (selected.length < maxN && progress) {
      progress = false;
      for (var mi = 0; mi < memberQueues.length && selected.length < maxN; mi++) {
        while (memberQueues[mi].length > 0) {
          var nextId = memberQueues[mi].shift();
          if (tryAdd(nextId)) {
            progress = true;
            break;
          }
        }
      }
    }

    // 剩余名额按原顺序补足未触犯硬禁忌的候选点
    for (var i = 0; i < list.length && selected.length < maxN; i++) {
      var sp = list[i];
      if ((sp.tags || []).some(function (t) { return hardExcl[t]; })) continue;
      tryAdd(sp.spotId);
    }

    return {
      ok: true,
      pool: selected,
      totalAvailable: list.filter(function (sp) { return String(sp.spotId) !== meetingId; }).length
    };
  }

  /* -------------------------------------------------------------------
   * 2. 确定性路线评估器 evaluateRoute(seqIds, ctx)
   *    严格区分 feasible / infeasible / unknown_data
   * ------------------------------------------------------------------- */
  function evaluateRoute(seqIds, ctx) {
    if (!Array.isArray(seqIds) || seqIds.length === 0) {
      return { status: "infeasible", violationCode: "empty_route", reason: "路线为空" };
    }
    var spotsById = ctx.spotsById || {};
    var edges = ctx.edges || {};
    var members = Array.isArray(ctx.members) ? ctx.members : [];
    var meetingSpotId = ctx.meetingSpotId != null ? String(ctx.meetingSpotId) : null;
    var bufferMin = typeof ctx.returnBufferMin === "number" ? ctx.returnBufferMin : DEFAULT_RETURN_BUFFER_MIN;

    if (meetingSpotId == null) {
      return { status: "unknown_data", violationCode: "missing_meeting_spot", reason: "尚未确认集合地点" };
    }
    if (typeof ctx.startMin !== "number" || !isFinite(ctx.startMin)) {
      return { status: "unknown_data", violationCode: "missing_start_time", reason: "尚未确认出发时间" };
    }

    // 检查锁定地点是否全部包含
    var lockedIds = Array.isArray(ctx.lockedStopIds) ? ctx.lockedStopIds.map(String) : [];
    for (var li = 0; li < lockedIds.length; li++) {
      if (seqIds.indexOf(lockedIds[li]) < 0) {
        return {
          status: "infeasible",
          violationCode: "missing_locked_stop",
          reason: "缺少锁定地点 " + lockedIds[li]
        };
      }
    }

    // 检查已完成前缀是否保持原序
    var completed = Array.isArray(ctx.completedStops) ? ctx.completedStops : [];
    for (var ci = 0; ci < completed.length; ci++) {
      if (String(seqIds[ci]) !== String(completed[ci].spotId)) {
        return {
          status: "infeasible",
          violationCode: "completed_prefix_broken",
          reason: "已完成站点必须保持在路线前缀"
        };
      }
    }

    // 汇总成员硬性限制（零预算 0 必须作为有效严格限制处理）
    var hardExcl = {};
    var minBudgetFen = Infinity;
    var minReturnByMin = Infinity;
    var minDepartLastByMin = Infinity;
    var hasLowWalkHard = false;

    members.forEach(function (mb) {
      (mb.hardExcl || []).forEach(function (t) { hardExcl[t] = true; });
      if (typeof mb.budgetFen === "number" && isFinite(mb.budgetFen)) {
        if (mb.budgetFen < minBudgetFen) minBudgetFen = mb.budgetFen;
      }
      if (typeof mb.returnByMin === "number" && isFinite(mb.returnByMin)) {
        if (mb.returnByMin < minReturnByMin) minReturnByMin = mb.returnByMin;
      }
      if (typeof mb.departLastByMin === "number" && isFinite(mb.departLastByMin)) {
        if (mb.departLastByMin < minDepartLastByMin) minDepartLastByMin = mb.departLastByMin;
      }
      if (mb.hardLowWalk) hasLowWalkHard = true;
    });

    // 全局行程上限也参与约束
    if (typeof ctx.returnByMin === "number" && isFinite(ctx.returnByMin) && ctx.returnByMin < minReturnByMin) {
      minReturnByMin = ctx.returnByMin;
    }
    if (typeof ctx.departLastByMin === "number" && isFinite(ctx.departLastByMin) && ctx.departLastByMin < minDepartLastByMin) {
      minDepartLastByMin = ctx.departLastByMin;
    }

    var t = ctx.startMin;
    var prevId = meetingSpotId;
    var trafficMin = 0;
    var costFen = 0; // 未付未来行程人均费用（分）
    var sharedCostFen = 0; // 未付未来行程团队共享费用（分）
    var unpaidCompletedGroupFen = 0; // 已发生但未付清金额（分）
    var futureUnpaidGroupFen = 0; // 未来仍需支付金额（分，已扣除对应站点已实付部分，绝不二次计费）
    var spentTotalFen = (typeof ctx.spentTotalFen === "number" && isFinite(ctx.spentTotalFen) && ctx.spentTotalFen >= 0) ? Math.round(ctx.spentTotalFen) : 0;
    var paidByVisitId = (ctx.paidByVisitId && typeof ctx.paidByVisitId === "object") ? ctx.paidByVisitId : {};
    var settledByVisitId = (ctx.settledByVisitId && typeof ctx.settledByVisitId === "object") ? ctx.settledByVisitId : {};
    var plannedVisitIds = Array.isArray(ctx.plannedVisitIds) ? ctx.plannedVisitIds : null;
    var visitIdBySpotId = (ctx.visitIdBySpotId && typeof ctx.visitIdBySpotId === "object") ? ctx.visitIdBySpotId : null;
    var plannedStaysMap = (ctx.plannedStays && typeof ctx.plannedStays === "object")
      ? ctx.plannedStays
      : ((ctx.stays && typeof ctx.stays === "object") ? ctx.stays : null);
    var dedupedDelays = dedupeExtraDelays(ctx.appliedDelays || ctx.extraDelays || []);
    var unverifiedLegacySpentFen = (typeof ctx.unverifiedLegacySpentFen === "number" && isFinite(ctx.unverifiedLegacySpentFen) && ctx.unverifiedLegacySpentFen > 0)
      ? Math.round(ctx.unverifiedLegacySpentFen)
      : 0;
    var groupBudgetTotalFen = (typeof ctx.groupBudgetTotalFen === "number" && isFinite(ctx.groupBudgetTotalFen)) ? ctx.groupBudgetTotalFen : Infinity;
    var memberCount = Math.max(1, members.length);
    var costUnknown = false;
    var timeline = [];
    var tagUnion = {};
    var seenStop = {};
    var effectivePlannedStays = {};
    var resolvedVisitIds = [];

    function legExtraDelayMin(fromId, toId) {
      var k = edgeKey(fromId, toId);
      var sum = 0;
      for (var di = 0; di < dedupedDelays.length; di++) {
        if (dedupedDelays[di].edgeKey === k) sum += dedupedDelays[di].delayMin;
      }
      return sum;
    }

    for (var i = 0; i < seqIds.length; i++) {
      var sid = String(seqIds[i]);
      if (seenStop[sid]) {
        return { status: "infeasible", violationCode: "duplicate_stop", reason: "路线包含重复站点" };
      }
      seenStop[sid] = true;
      var sp = spotsById[sid];
      if (!sp) {
        return { status: "unknown_data", violationCode: "missing_spot", reason: "缺少站点数据：" + sid };
      }

      // 硬性禁忌检查
      var tags = Array.isArray(sp.tags) ? sp.tags : [];
      for (var ti = 0; ti < tags.length; ti++) {
        if (hardExcl[tags[ti]]) {
          return {
            status: "infeasible",
            violationCode: "hard_exclusion",
            reason: sp.name + " 触发硬性禁忌「" + tags[ti] + "」",
            violatedTag: tags[ti],
            violatedSpotId: sid
          };
        }
        tagUnion[tags[ti]] = true;
      }
      if (hasLowWalkHard) {
        if (sp.walkIntensity === "high") {
          return { status: "infeasible", violationCode: "hard_walk_limit", reason: sp.name + " 步行强度过高" };
        }
        if (!sp.walkIntensity || sp.walkIntensity === "unknown") {
          return { status: "unknown_data", violationCode: "unknown_walk_intensity", reason: sp.name + " 缺少步行强度数据，无法验证硬限制" };
        }
      }

      // 已完成站仅记录进度与离站时刻；费用严格按 visitId 关联真实账本，绝不回退按 spotId 误抵扣
      if (i < completed.length) {
        var cStop = completed[i];
        var cVisitId = cStop.visitId ? String(cStop.visitId) : ((plannedVisitIds && plannedVisitIds[i]) ? String(plannedVisitIds[i]) : null);
        resolvedVisitIds.push(cVisitId);
        var cEdge = getEdge(edges, prevId, sid);
        var cTravel = cEdge ? cEdge.minutes : 0;
        trafficMin += cTravel;
        var cSpCost = (typeof sp.costMaxFen === "number" && isFinite(sp.costMaxFen))
          ? sp.costMaxFen
          : (typeof sp.costFen === "number" && isFinite(sp.costFen) ? sp.costFen : null);
        var cSpShared = (typeof sp.sharedCostFen === "number" && isFinite(sp.sharedCostFen) && sp.sharedCostFen > 0) ? Math.round(sp.sharedCostFen) : 0;
        var visitPaid = (cVisitId && typeof paidByVisitId[cVisitId] === "number")
          ? Math.max(0, Math.round(paidByVisitId[cVisitId]))
          : 0;
        var isVisitSettled = Boolean(cStop.confirmedSettled === true || (cVisitId && settledByVisitId[cVisitId] === true));
        if (cStop.paymentState === "unknown") {
          costUnknown = true;
        } else if (cStop.paymentState === "unpaid") {
          if (!isVisitSettled) {
            var estUnpaid = (typeof cStop.estimatedTotalFen === "number" && isFinite(cStop.estimatedTotalFen))
              ? Math.round(cStop.estimatedTotalFen)
              : (cSpCost !== null ? cSpCost * memberCount + cSpShared : null);
            if (estUnpaid === null) costUnknown = true;
            else unpaidCompletedGroupFen += Math.max(0, estUnpaid - visitPaid);
          }
        } else if (cStop.paymentState === "paid") {
          // 优惠结清（confirmedSettled / settledByVisitId）后不补齐差额；未结清的部分支付补算余款
          if (!isVisitSettled && typeof cStop.estimatedTotalFen === "number" && isFinite(cStop.estimatedTotalFen) && visitPaid < Math.round(cStop.estimatedTotalFen)) {
            unpaidCompletedGroupFen += (Math.round(cStop.estimatedTotalFen) - visitPaid);
          }
        }
        var cArrive = typeof cStop.arriveMin === "number" ? cStop.arriveMin : t + cTravel;
        var cStay = typeof cStop.departMin === "number" ? Math.max(0, cStop.departMin - cArrive) : 0;
        effectivePlannedStays[sid] = cStay;
        timeline.push({
          visitId: cVisitId,
          spotId: sid,
          name: sp.name,
          arriveMin: cArrive,
          waitMin: 0,
          stayMin: cStay,
          departMin: cStop.departMin,
          travelMin: cTravel,
          extraDelayMin: 0,
          done: true
        });
        t = cStop.departMin;
        prevId = sid;
        continue;
      }

      // 通行时间边查找（缺边绝不按 0 分钟处理！）
      var edge = getEdge(edges, prevId, sid);
      if (!edge) {
        return {
          status: "unknown_data",
          violationCode: "missing_edge",
          reason: "缺少从 " + prevId + " 到 " + sp.name + " 的通行时间数据",
          missingEdge: edgeKey(prevId, sid)
        };
      }
      var legDelay = legExtraDelayMin(prevId, sid);
      var legTotal = edge.minutes + legDelay;
      trafficMin += legTotal;
      var arrive = t + legTotal;
      var wait = 0;

      // 预约/营业时间窗检查
      if (sp.appointmentMin != null) {
        if (arrive > sp.appointmentMin) {
          return {
            status: "infeasible",
            violationCode: "appointment_missed",
            reason: sp.name + " 预约迟到（预计 " + min2hm(arrive) + " 到达，预约 " + min2hm(sp.appointmentMin) + "）"
          };
        }
        wait = sp.appointmentMin - arrive;
        arrive = sp.appointmentMin;
      } else if (Array.isArray(sp.openWindow) && sp.openWindow.length === 2) {
        if (arrive < sp.openWindow[0]) {
          wait = sp.openWindow[0] - arrive;
          arrive = sp.openWindow[0];
        }
      }

      var minStay = typeof sp.minStayMin === "number" && isFinite(sp.minStayMin) ? Math.round(sp.minStayMin) : 45;
      var stayMin;
      if (plannedStaysMap && typeof plannedStaysMap[sid] === "number" && isFinite(plannedStaysMap[sid])) {
        stayMin = Math.round(plannedStaysMap[sid]);
      } else if (typeof sp.plannedStayMin === "number" && isFinite(sp.plannedStayMin)) {
        stayMin = Math.round(sp.plannedStayMin);
      } else {
        stayMin = minStay;
      }
      if (stayMin < minStay) {
        return {
          status: "infeasible",
          violationCode: "below_min_stay",
          violatedSpotId: sid,
          reason: sp.name + " 计划停留 " + stayMin + " 分钟低于最短停留要求 " + minStay + " 分钟"
        };
      }
      effectivePlannedStays[sid] = stayMin;
      var depart = arrive + stayMin;

      if (Array.isArray(sp.openWindow) && sp.openWindow.length === 2 && depart > sp.openWindow[1]) {
        return {
          status: "infeasible",
          violationCode: "open_window_exceeded",
          reason: sp.name + " 超出营业时间（预计 " + min2hm(depart) + " 离开，打烊 " + min2hm(sp.openWindow[1]) + "）"
        };
      }

      var pVisitId = (plannedVisitIds && plannedVisitIds[i])
        ? String(plannedVisitIds[i])
        : ((visitIdBySpotId && visitIdBySpotId[sid]) ? String(visitIdBySpotId[sid]) : null);
      resolvedVisitIds.push(pVisitId);

      var spCost = (typeof sp.costMaxFen === "number" && isFinite(sp.costMaxFen))
        ? sp.costMaxFen
        : (typeof sp.costFen === "number" && isFinite(sp.costFen) ? sp.costFen : null);
      var spShared = (typeof sp.sharedCostFen === "number" && isFinite(sp.sharedCostFen) && sp.sharedCostFen > 0)
        ? Math.round(sp.sharedCostFen)
        : 0;
      if (spCost === null) {
        costUnknown = true;
      } else {
        var stopFullGroupFen = spCost * memberCount + spShared;
        // 严格按 visitId 匹配已实付，严禁使用 paidBySpotId 跨访问误抵扣！
        var alreadyPaidForVisit = (pVisitId && typeof paidByVisitId[pVisitId] === "number" && isFinite(paidByVisitId[pVisitId]) && paidByVisitId[pVisitId] > 0)
          ? Math.round(paidByVisitId[pVisitId])
          : 0;
        var isPlannedSettled = Boolean(pVisitId && settledByVisitId[pVisitId] === true);
        var stopRemGroupFen = isPlannedSettled ? 0 : Math.max(0, stopFullGroupFen - alreadyPaidForVisit);
        futureUnpaidGroupFen += stopRemGroupFen;
        if (alreadyPaidForVisit === 0 && !isPlannedSettled) {
          costFen += spCost;
          sharedCostFen += spShared;
        }
      }

      timeline.push({
        visitId: pVisitId,
        spotId: sid,
        name: sp.name,
        arriveMin: arrive,
        waitMin: wait,
        stayMin: stayMin,
        departMin: depart,
        travelMin: edge.minutes,
        extraDelayMin: legDelay,
        done: false
      });
      t = depart;
      prevId = sid;
    }

    var lastDepartMin = t;
    var remainingGroupCostFen = unpaidCompletedGroupFen + futureUnpaidGroupFen;
    var memberSpentSum = 0;
    members.forEach(function (mb) {
      if (typeof mb.spentFen === "number" && isFinite(mb.spentFen) && mb.spentFen > 0) {
        memberSpentSum += Math.round(mb.spentFen);
      }
    });
    // 唯一计算口径：若账本已有逐人已承担净额，直接使用账本净额；历史待核对金额单独阻断预算放行
    var effectiveSpentTotalFen = memberSpentSum > 0 ? memberSpentSum : Math.round(spentTotalFen);
    var totalGroupCostFen = effectiveSpentTotalFen + remainingGroupCostFen;

    var memberIdsList = members.map(function (mb) { return String(mb.id); });
    var remShareMap = splitAmountByMemberIds(remainingGroupCostFen, memberIdsList);
    var sharedSlices = splitSharedCostExact(sharedCostFen, memberCount);
    var spentShareMap = memberSpentSum > 0
      ? null
      : splitAmountByMemberIds(effectiveSpentTotalFen, memberIdsList);

    // 历史待核对金额在存在任何预算约束时必须阻断自动放行（B01 #4）
    var hasAnyBudgetCap = isFinite(groupBudgetTotalFen) || members.some(function (mb) {
      return typeof mb.budgetFen === "number" && isFinite(mb.budgetFen);
    });
    if (unverifiedLegacySpentFen > 0 && hasAnyBudgetCap) {
      return {
        status: "unknown_data",
        violationCode: "unverified_legacy_spent",
        reason: "存在待核对的历史已花金额 " + fen2yuan(unverifiedLegacySpentFen) + "，确认前禁止预算放行"
      };
    }

    // 1) 逐成员个人预算硬限制（B05：绝不用团队平均掩盖单个成员个人超支！）
    var memberOutlays = [];
    for (var mi = 0; mi < members.length; mi++) {
      var mb = members[mi];
      var mbSpent = memberSpentSum > 0
        ? ((typeof mb.spentFen === "number" && isFinite(mb.spentFen) && mb.spentFen > 0) ? Math.round(mb.spentFen) : 0)
        : (spentShareMap[String(mb.id)] || 0);
      var mbRem = remShareMap[String(mb.id)] || 0;
      var ownOutlay = mbSpent + mbRem;
      memberOutlays.push({ id: mb.id, spentFen: mbSpent, remainingFen: mbRem, totalFen: ownOutlay });
      if (typeof mb.budgetFen === "number" && isFinite(mb.budgetFen)) {
        if (costUnknown) {
          return {
            status: "unknown_data",
            violationCode: "unknown_cost_under_budget",
            reason: "存在费用待核实的地点，无法验证成员 " + (mb.name || mb.id) + " 的个人预算上限 " + fen2yuan(mb.budgetFen)
          };
        }
        if (ownOutlay > mb.budgetFen) {
          return {
            status: "infeasible",
            violationCode: "budget_exceeded",
            overBudgetFen: ownOutlay - mb.budgetFen,
            violatedMember: mb.id,
            memberOutlayFen: ownOutlay,
            reason: "成员 " + (mb.name || mb.id) + " 个人累计支出 " + fen2yuan(ownOutlay) + " 超过个人预算上限 " + fen2yuan(mb.budgetFen) + "（超支 " + fen2yuan(ownOutlay - mb.budgetFen) + "）"
          };
        }
      }
    }

    // 2) 团队总预算硬限制（已花费用 + 剩余共享费用 + 剩余人均费用 * 人数）
    if (isFinite(groupBudgetTotalFen)) {
      if (costUnknown) {
        return {
          status: "unknown_data",
          violationCode: "unknown_cost_under_group_budget",
          reason: "存在费用待核实的地点，无法验证团队总预算上限 " + fen2yuan(groupBudgetTotalFen)
        };
      }
      if (totalGroupCostFen > groupBudgetTotalFen) {
        return {
          status: "infeasible",
          violationCode: "group_budget_exceeded",
          overBudgetFen: totalGroupCostFen - groupBudgetTotalFen,
          totalGroupCostFen: totalGroupCostFen,
          spentTotalFen: effectiveSpentTotalFen,
          remainingGroupCostFen: remainingGroupCostFen,
          reason: "团队累计总费用 " + fen2yuan(totalGroupCostFen) + "（已花 " + fen2yuan(effectiveSpentTotalFen) + " + 剩余 " + fen2yuan(remainingGroupCostFen) + "）超过总预算上限 " + fen2yuan(groupBudgetTotalFen) + "（超支 " + fen2yuan(totalGroupCostFen - groupBudgetTotalFen) + "）"
        };
      }
    }

    // 1) 末站离站时间硬限制（departLastByMin）：恰好到点视为可行
    if (isFinite(minDepartLastByMin) && lastDepartMin > minDepartLastByMin) {
      var depOver = lastDepartMin - minDepartLastByMin;
      return {
        status: "infeasible",
        violationCode: "depart_last_exceeded",
        overtimeMin: depOver,
        lastDepartMin: lastDepartMin,
        reason: "末站预计 " + min2hm(lastDepartMin) + " 离开，超过最晚离站 " + min2hm(minDepartLastByMin) + "（超时 " + depOver + " 分钟）"
      };
    }

    // 2) 返程边查找（缺回程数据 → 明确返回 unknown_data，不得报确定无解！）
    var retEdge = getEdge(edges, prevId, meetingSpotId);
    if (!retEdge) {
      return {
        status: "unknown_data",
        violationCode: "missing_return_edge",
        lastDepartMin: lastDepartMin,
        reason: "缺少从末站返回集合地点的通行时间数据，暂无法核验返程时刻",
        missingEdge: edgeKey(prevId, meetingSpotId)
      };
    }

    var retDelay = legExtraDelayMin(prevId, meetingSpotId);
    var retTotal = retEdge.minutes + retDelay;
    trafficMin += retTotal;
    var returnMin = lastDepartMin + retTotal + bufferMin;

    // 3) 回到集合点时间硬限制（returnByMin）：恰好到点视为可行
    if (isFinite(minReturnByMin) && returnMin > minReturnByMin) {
      var retOver = returnMin - minReturnByMin;
      return {
        status: "infeasible",
        violationCode: "return_time_exceeded",
        overtimeMin: retOver,
        lastDepartMin: lastDepartMin,
        returnMin: returnMin,
        returnTravelMin: retTotal,
        returnDelayMin: retDelay,
        reason: "含回程 " + retTotal + " 分钟与 " + bufferMin + " 分钟缓冲预计 " + min2hm(returnMin) + " 返回集合点，超过 " + min2hm(minReturnByMin) + "（超时 " + retOver + " 分钟）"
      };
    }

    // 公平性与偏好覆盖率计算
    var covers = [];
    var memberFairness = [];
    var softPenaltyTotal = 0;

    members.forEach(function (mb) {
      var prefs = Array.isArray(mb.prefs) ? mb.prefs : [];
      var hitList = [];
      var missList = [];
      prefs.forEach(function (p) {
        if (tagUnion[p]) hitList.push(p);
        else missList.push(p);
      });
      var softViol = [];
      (mb.softExcl || []).forEach(function (sx) {
        if (tagUnion[sx]) softViol.push(sx);
      });
      if (mb.softLowWalk) {
        var highWalkStops = seqIds.filter(function (id) { return spotsById[id] && spotsById[id].walkIntensity === "high"; });
        if (highWalkStops.length) softViol.push("步行偏多");
      }
      softPenaltyTotal += softViol.length * 0.05;

      var cov = prefs.length > 0 ? hitList.length / prefs.length : null;
      if (cov !== null) covers.push(cov);
      memberFairness.push({
        id: mb.id,
        name: mb.name || mb.id,
        prefsTotal: prefs.length,
        prefsHit: hitList.length,
        hitPrefs: hitList,
        missedPrefs: missList,
        coverage: cov,
        softExclViolated: softViol
      });
    });

    var coverAvg = covers.length > 0
      ? covers.reduce(function (a, b) { return a + b; }, 0) / covers.length
      : 1;
    var coverMin = covers.length > 0 ? Math.min.apply(null, covers) : 1;

    var windowSpan = isFinite(minReturnByMin)
      ? Math.max(1, minReturnByMin - ctx.startMin)
      : Math.max(1, returnMin - ctx.startMin);
    var trafficRatio = Math.min(1, trafficMin / windowSpan);
    var budgetRatio = (isFinite(minBudgetFen) && minBudgetFen > 0 && !costUnknown)
      ? Math.min(1, costFen / minBudgetFen)
      : 0;

    var score = (typeof ctx.customUtilityFn === "function")
      ? ctx.customUtilityFn(seqIds, {
        timeline: timeline,
        lastDepartMin: lastDepartMin,
        returnMin: returnMin,
        costFen: costFen,
        coverAvg: coverAvg,
        coverMin: coverMin,
        trafficMin: trafficMin
      })
      : (0.40 * coverAvg + 0.30 * coverMin - 0.20 * trafficRatio - 0.10 * budgetRatio - softPenaltyTotal);

    var returnMarginMin = isFinite(minReturnByMin) ? (minReturnByMin - returnMin) : null;
    var departMarginMin = isFinite(minDepartLastByMin) ? (minDepartLastByMin - lastDepartMin) : null;

    return {
      status: "feasible",
      routeKey: seqIds.join("|"),
      seqIds: seqIds.slice(),
      visitIds: resolvedVisitIds,
      plannedStays: effectivePlannedStays,
      appliedDelays: cloneDeep(dedupedDelays),
      timeline: timeline,
      trafficMin: trafficMin,
      returnTravelMin: retTotal,
      returnDelayMin: retDelay,
      returnBufferMin: bufferMin,
      lastDepartMin: lastDepartMin,
      returnMin: returnMin,
      returnMarginMin: returnMarginMin,
      departMarginMin: departMarginMin,
      costFen: costUnknown ? null : costFen,
      sharedCostFen: sharedCostFen,
      spentTotalFen: effectiveSpentTotalFen,
      remainingGroupCostFen: costUnknown ? null : remainingGroupCostFen,
      totalGroupCostFen: costUnknown ? null : totalGroupCostFen,
      memberOutlays: memberOutlays,
      sharedSlices: sharedSlices,
      costUnknown: costUnknown,
      coverAvg: coverAvg,
      coverMin: coverMin,
      memberFairness: memberFairness,
      tagUnion: tagUnion,
      score: Number(score.toFixed(6))
    };
  }

  /**
   * 延误事件去重（按 eventId / delayKey 幂等去重，同一事件绝不重复叠加）
   */
  function dedupeExtraDelays(rawList) {
    if (!Array.isArray(rawList) || !rawList.length) return [];
    var seen = {};
    var out = [];
    for (var i = 0; i < rawList.length; i++) {
      var d = rawList[i];
      if (!d || typeof d !== "object") continue;
      var ek = String(d.edgeKey || "").trim();
      var dm = Number(d.delayMin);
      if (!ek || !isFinite(dm) || dm <= 0) continue;
      var dedupeId = d.eventId ? ("ev:" + String(d.eventId)) : (d.delayKey ? ("dk:" + String(d.delayKey)) : ("idx:" + i + ":" + ek));
      if (seen[dedupeId]) continue;
      seen[dedupeId] = true;
      out.push({
        eventId: d.eventId ? String(d.eventId) : null,
        delayKey: d.delayKey ? String(d.delayKey) : null,
        edgeKey: ek,
        delayMin: Math.round(dm)
      });
    }
    return out;
  }

  /**
   * 统一候选行程求值入口（供预览 extensions/v34/proposal.js 与正式采纳 lumina-v3-ui.js 共同调用）
   * 严禁预览与正式采纳各算一套，保证预计返回时刻、费用与硬约束判定逐分一致。
   */
  function evaluateTripCandidate(seqIds, baseCtx, adjustment) {
    adjustment = adjustment || {};
    var merged = Object.assign({}, baseCtx || {});
    if (adjustment.plannedStays && typeof adjustment.plannedStays === "object") {
      merged.plannedStays = cloneDeep(adjustment.plannedStays);
    } else if (adjustment.stays && typeof adjustment.stays === "object") {
      merged.plannedStays = cloneDeep(adjustment.stays);
    }
    if (Array.isArray(adjustment.appliedDelays)) {
      merged.appliedDelays = dedupeExtraDelays(adjustment.appliedDelays);
    } else if (Array.isArray(adjustment.extraDelays)) {
      merged.appliedDelays = dedupeExtraDelays(adjustment.extraDelays);
    }
    if (Array.isArray(adjustment.plannedVisitIds)) {
      merged.plannedVisitIds = adjustment.plannedVisitIds.slice();
    }
    if (typeof adjustment.returnBufferMin === "number" && isFinite(adjustment.returnBufferMin)) {
      merged.returnBufferMin = adjustment.returnBufferMin;
    }
    if (!Array.isArray(seqIds) || seqIds.length === 0) {
      // 直接返程（0 个未访问站）：预计返回即为出发或最后已完成站离站时刻 + 缓冲
      var comp = Array.isArray(merged.completedStops) ? merged.completedStops : [];
      var retMin = comp.length > 0 ? comp[comp.length - 1].departMin : (merged.startMin || 0);
      return {
        status: "feasible",
        emptyRoute: true,
        routeKey: "",
        seqIds: [],
        visitIds: [],
        plannedStays: {},
        appliedDelays: dedupeExtraDelays(merged.appliedDelays || []),
        timeline: [],
        trafficMin: 0,
        returnTravelMin: 0,
        returnDelayMin: 0,
        returnBufferMin: typeof merged.returnBufferMin === "number" ? merged.returnBufferMin : DEFAULT_RETURN_BUFFER_MIN,
        lastDepartMin: retMin,
        returnMin: retMin,
        costFen: 0,
        sharedCostFen: 0,
        spentTotalFen: merged.spentTotalFen || 0,
        remainingGroupCostFen: 0,
        totalGroupCostFen: merged.spentTotalFen || 0,
        costUnknown: false,
        score: 0
      };
    }
    return evaluateRoute(seqIds, merged);
  }

  /* -------------------------------------------------------------------
   * 3. 统一有序候选路线集生成与枚举（2–4 站有序排列，按稳定 ID 字典序生成）
   *    8 个互异地点不重复访问：2-3 站 = 392 条，2-4 站 = 2080 条（剪枝前）
   * ------------------------------------------------------------------- */
  function generateCandidateSequences(ctx, opts) {
    opts = opts || {};
    var minStops = typeof opts.minStops === "number" ? opts.minStops : 2;
    var maxStops = typeof opts.maxStops === "number" ? opts.maxStops : 4;
    if (Array.isArray(ctx.candidateSequences)) {
      return ctx.candidateSequences.map(function (seq) { return seq.map(String); });
    }
    var poolIds = (ctx.candidateSpotIds || []).map(String).slice().sort();
    var completed = Array.isArray(ctx.completedStops) ? ctx.completedStops.map(function (c) { return String(c.spotId); }) : [];
    var used = {};
    completed.forEach(function (id) { used[id] = true; });
    var sequences = [];

    function dfs(cur) {
      if (cur.length >= minStops) {
        sequences.push(cur.slice());
      }
      if (cur.length >= maxStops) return;
      for (var i = 0; i < poolIds.length; i++) {
        var id = poolIds[i];
        if (used[id]) continue;
        used[id] = true;
        cur.push(id);
        dfs(cur);
        cur.pop();
        used[id] = false;
      }
    }
    dfs(completed.slice());
    return sequences;
  }

  function enumerateRoutes(ctx, opts) {
    opts = opts || {};
    var feasible = [];
    var infeasible = [];
    var unknownData = [];
    var sequences = Array.isArray(opts.precomputedSequences)
      ? opts.precomputedSequences
      : generateCandidateSequences(ctx, opts);

    for (var si = 0; si < sequences.length; si++) {
      var seq = sequences[si];
      var r = evaluateRoute(seq, ctx);
      if (r.status === "feasible") feasible.push(r);
      else if (r.status === "unknown_data") unknownData.push({ seqIds: seq.slice(), eval: r });
      else infeasible.push({ seqIds: seq.slice(), eval: r });
    }

    feasible.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      var cA = typeof a.totalGroupCostFen === "number" ? a.totalGroupCostFen : Infinity;
      var cB = typeof b.totalGroupCostFen === "number" ? b.totalGroupCostFen : Infinity;
      if (cA !== cB) return cA - cB;
      if (a.returnMin !== b.returnMin) return a.returnMin - b.returnMin;
      return a.routeKey.localeCompare(b.routeKey);
    });

    return {
      feasible: feasible,
      infeasible: infeasible,
      unknownData: unknownData,
      triedCount: sequences.length
    };
  }

  /* -------------------------------------------------------------------
   * 4. 独立硬条件复核器（用于赛题验证：已知硬违规 0、未知硬自动发布 0）
   * ------------------------------------------------------------------- */
  function verifyRouteIndependent(route, ctx) {
    if (!route || !Array.isArray(route.seqIds)) {
      return { valid: false, reason: "路线对象无效" };
    }
    var check = evaluateRoute(route.seqIds, ctx);
    return {
      valid: check.status === "feasible",
      status: check.status,
      reason: check.status === "feasible" ? "全部硬条件已核验通过" : check.reason
    };
  }

  /* -------------------------------------------------------------------
   * 5. 把某个问题选项应用到上下文（纯函数；硬约束单调收紧，绝不静默放宽）
   * ------------------------------------------------------------------- */
  function applyOptionToCtx(baseCtx, memberId, option) {
    var next = {
      spotsById: baseCtx.spotsById,
      edges: baseCtx.edges,
      meetingSpotId: baseCtx.meetingSpotId,
      lockedStopIds: baseCtx.lockedStopIds ? baseCtx.lockedStopIds.slice() : [],
      completedStops: baseCtx.completedStops ? cloneDeep(baseCtx.completedStops) : [],
      candidateSpotIds: baseCtx.candidateSpotIds ? baseCtx.candidateSpotIds.slice() : undefined,
      candidateSequences: baseCtx.candidateSequences ? cloneDeep(baseCtx.candidateSequences) : undefined,
      startMin: baseCtx.startMin,
      returnByMin: baseCtx.returnByMin,
      departLastByMin: baseCtx.departLastByMin,
      returnBufferMin: baseCtx.returnBufferMin,
      groupBudgetTotalFen: baseCtx.groupBudgetTotalFen,
      spentTotalFen: baseCtx.spentTotalFen,
      paidBySpotId: baseCtx.paidBySpotId ? cloneDeep(baseCtx.paidBySpotId) : {},
      paidByVisitId: baseCtx.paidByVisitId ? cloneDeep(baseCtx.paidByVisitId) : {},
      settledByVisitId: baseCtx.settledByVisitId ? cloneDeep(baseCtx.settledByVisitId) : {},
      plannedVisitIds: Array.isArray(baseCtx.plannedVisitIds) ? baseCtx.plannedVisitIds.slice() : undefined,
      visitIdBySpotId: baseCtx.visitIdBySpotId ? cloneDeep(baseCtx.visitIdBySpotId) : undefined,
      plannedStays: baseCtx.plannedStays ? cloneDeep(baseCtx.plannedStays) : undefined,
      appliedDelays: Array.isArray(baseCtx.appliedDelays) ? cloneDeep(baseCtx.appliedDelays) : undefined,
      unverifiedLegacySpentFen: baseCtx.unverifiedLegacySpentFen || 0,
      missingItems: baseCtx.missingItems ? baseCtx.missingItems.slice() : [],
      dismissedMissing: baseCtx.dismissedMissing ? baseCtx.dismissedMissing.slice() : [],
      customUtilityFn: baseCtx.customUtilityFn,
      members: cloneDeep(baseCtx.members || [])
    };
    if (!option || !option.field) return next;
    if (!isValidFieldValue(option.field, option.value)) return next;

    var target = null;
    if (memberId != null) {
      for (var i = 0; i < next.members.length; i++) {
        if (String(next.members[i].id) === String(memberId)) {
          target = next.members[i];
          break;
        }
      }
    }

    var f = option.field;
    var v = option.value;
    if (f === "returnByMin") {
      if (target) {
        target.returnByMin = target.returnByMin == null ? v : Math.min(target.returnByMin, v);
      } else if (memberId == null) {
        next.returnByMin = next.returnByMin == null ? v : Math.min(next.returnByMin, v);
      }
    } else if (f === "departLastByMin") {
      if (target) {
        target.departLastByMin = target.departLastByMin == null ? v : Math.min(target.departLastByMin, v);
      } else if (memberId == null) {
        next.departLastByMin = next.departLastByMin == null ? v : Math.min(next.departLastByMin, v);
      }
    } else if (f === "budgetPerPersonFen") {
      if (target) {
        target.budgetFen = target.budgetFen == null ? v : Math.min(target.budgetFen, v);
      }
    } else if (f === "budgetTotalFen") {
      next.groupBudgetTotalFen = next.groupBudgetTotalFen == null ? v : Math.min(next.groupBudgetTotalFen, v);
    } else if (f === "excludedTag") {
      if (target) {
        target.hardExcl = target.hardExcl || [];
        if (target.hardExcl.indexOf(v) < 0) target.hardExcl.push(v);
      }
    } else if (f === "softExcludedTag") {
      if (target) {
        target.softExcl = target.softExcl || [];
        if (target.softExcl.indexOf(v) < 0) target.softExcl.push(v);
      }
    } else if (f === "preferTag") {
      if (target) {
        target.prefs = target.prefs || [];
        if (target.prefs.indexOf(v) < 0) target.prefs.push(v);
      }
    } else if (f === "lowWalking") {
      if (target && v === true) target.softLowWalk = true;
    } else if (f === "startMin") {
      next.startMin = v;
    }
    return next;
  }

  /* -------------------------------------------------------------------
   * 6. 核心创新：「只问一句」全局联合情景模拟与问题排序引擎（rc3 全局联合求解）
   *    - 覆盖全部未决问题的笛卡尔积联合解释（默认上限 64，支持 >=5 道二选一 = 32 种解释及多选项）
   *    - 统一有序候选集（只生成一次），全局可行交集 ⋂ F(s)，最小最大遗憾 + 稳定破平
   *    - 排列无关、选项顺序无关；超组合上限或超耗时上限返回 search_limit_exceeded，绝不误放行
   * ------------------------------------------------------------------- */
  function compareRoutesForCommonTieBreak(a, b) {
    var cA = typeof a.totalGroupCostFen === "number" ? a.totalGroupCostFen : Infinity;
    var cB = typeof b.totalGroupCostFen === "number" ? b.totalGroupCostFen : Infinity;
    if (cA !== cB) return cA - cB;
    if (a.returnMin !== b.returnMin) return a.returnMin - b.returnMin;
    return String(a.routeKey).localeCompare(String(b.routeKey));
  }

  function rankClarificationQuestions(baseCtx, questions, opts) {
    opts = opts || {};
    var regretThreshold = typeof opts.regretThreshold === "number"
      ? opts.regretThreshold
      : DEFAULT_REGRET_THRESHOLD;
    var maxCombinations = typeof opts.maxCombinations === "number" && opts.maxCombinations > 0
      ? Math.floor(opts.maxCombinations)
      : DEFAULT_MAX_COMBINATIONS;
    var maxComputeMs = typeof opts.maxComputeMs === "number" && opts.maxComputeMs > 0
      ? Math.floor(opts.maxComputeMs)
      : DEFAULT_MAX_COMPUTE_MS;

    // 过滤非法问题，并按稳定问题 ID 规范化排序（确保 24/120 种排列完全同解）
    var validQuestions = (questions || []).filter(function (q) {
      if (!q || !Array.isArray(q.options) || q.options.length < 2) return false;
      var seenOpt = {};
      for (var oi = 0; oi < q.options.length; oi++) {
        var o = q.options[oi];
        if (!o || !isValidFieldValue(o.field, o.value)) return false;
        var key = String(o.field) + ":" + String(o.value);
        if (seenOpt[key]) return false;
        seenOpt[key] = true;
      }
      return true;
    }).slice().sort(function (a, b) {
      return String(a.id).localeCompare(String(b.id));
    });

    var t0 = Date.now();

    if (baseCtx.meetingSpotId == null || typeof baseCtx.startMin !== "number" || !isFinite(baseCtx.startMin)) {
      return {
        status: "missing_prerequisites",
        shouldAsk: true,
        rankedQuestions: [],
        deferredQuestions: validQuestions,
        topQuestion: null,
        missing: [
          baseCtx.meetingSpotId == null ? "meetingSpotId" : null,
          (typeof baseCtx.startMin !== "number" || !isFinite(baseCtx.startMin)) ? "startMin" : null
        ].filter(Boolean),
        computeMs: Date.now() - t0
      };
    }

    // 关键缺失信息（预算/时间/集合点/冲突）阻断自动放行
    var rawMissing = Array.isArray(opts.missingItems)
      ? opts.missingItems
      : (Array.isArray(baseCtx.missingItems) ? baseCtx.missingItems : []);
    var dismissedSet = {};
    var rawDismissed = Array.isArray(opts.dismissedMissing)
      ? opts.dismissedMissing
      : (Array.isArray(baseCtx.dismissedMissing) ? baseCtx.dismissedMissing : []);
    rawDismissed.forEach(function (d) { dismissedSet[String(d)] = true; });
    var classifiedMissing = classifyMissingItems(rawMissing).filter(function (item) {
      return !dismissedSet[item.text];
    });
    var criticalMissing = classifiedMissing.filter(function (item) { return item.severity === "critical"; });
    var optionalMissing = classifiedMissing.filter(function (item) { return item.severity !== "critical"; });

    if (criticalMissing.length > 0) {
      return {
        status: "needs_missing_info",
        shouldAsk: true,
        regretThreshold: regretThreshold,
        criticalMissing: criticalMissing,
        optionalMissing: optionalMissing,
        rankedQuestions: [],
        deferredQuestions: validQuestions,
        topQuestion: null,
        commonBestRoute: null,
        globalCommonCount: 0,
        computeMs: Date.now() - t0
      };
    }

    // 统一生成一次有序候选集
    var candidateSequences = generateCandidateSequences(baseCtx, opts);
    var enumOpts = {
      minStops: opts.minStops,
      maxStops: opts.maxStops,
      precomputedSequences: candidateSequences
    };

    // 无待澄清二义问题：直接求解基准上下文
    if (validQuestions.length === 0) {
      var baseSol = enumerateRoutes(baseCtx, enumOpts);
      if (baseSol.feasible.length === 0) {
        return {
          status: baseSol.unknownData.length > 0 ? "insufficient_data" : "infeasible",
          shouldAsk: false,
          criticalMissing: [],
          optionalMissing: optionalMissing,
          rankedQuestions: [],
          deferredQuestions: [],
          topQuestion: null,
          commonBestRoute: null,
          totalCombinations: 1,
          peakCandidateCount: candidateSequences.length,
          unknownDataReasons: baseSol.unknownData.slice(0, 3).map(function (u) { return u.eval.reason; }),
          infeasibleReasons: baseSol.infeasible.slice(0, 3).map(function (u) { return u.eval.reason; }),
          computeMs: Date.now() - t0
        };
      }
      return {
        status: "ready",
        shouldAsk: false,
        criticalMissing: [],
        optionalMissing: optionalMissing,
        rankedQuestions: [],
        deferredQuestions: [],
        topQuestion: null,
        commonBestRoute: baseSol.feasible[0],
        totalCombinations: 1,
        peakCandidateCount: candidateSequences.length,
        computeMs: Date.now() - t0
      };
    }

    // 计算全局联合解释总数 = ∏ options.length；超限返回 search_limit_exceeded，绝不抽样标作全局安全
    var k = validQuestions.length;
    var radices = validQuestions.map(function (q) { return q.options.length; });
    var totalCombinations = 1;
    for (var ri = 0; ri < k; ri++) {
      totalCombinations *= radices[ri];
      if (totalCombinations > maxCombinations) {
        return {
          status: "search_limit_exceeded",
          shouldAsk: true,
          limitExceeded: true,
          limitReason: "组合数超过上限（" + totalCombinations + " > " + maxCombinations + "）",
          regretThreshold: regretThreshold,
          criticalMissing: [],
          optionalMissing: optionalMissing,
          rankedQuestions: [],
          deferredQuestions: validQuestions,
          topQuestion: null,
          commonBestRoute: null,
          globalCommonCount: 0,
          totalCombinations: totalCombinations,
          maxCombinations: maxCombinations,
          peakCandidateCount: candidateSequences.length,
          computeMs: Date.now() - t0
        };
      }
    }

    // 1) 枚举全部全局联合解释（混合进制展开，完整覆盖 2^k 或 ∏ m_i 种组合）
    var scenarios = [];
    var anyUnknown = false;
    var anyFeasible = false;
    var sampleUnknownReasons = [];
    var sampleInfeasibleReasons = [];

    for (var idx = 0; idx < totalCombinations; idx++) {
      if (idx > 0 && (Date.now() - t0) > maxComputeMs) {
        return {
          status: "search_limit_exceeded",
          shouldAsk: true,
          limitExceeded: true,
          limitReason: "求解耗时超过上限（>" + maxComputeMs + "ms）",
          regretThreshold: regretThreshold,
          criticalMissing: [],
          optionalMissing: optionalMissing,
          rankedQuestions: [],
          deferredQuestions: validQuestions,
          topQuestion: null,
          commonBestRoute: null,
          globalCommonCount: 0,
          totalCombinations: totalCombinations,
          maxCombinations: maxCombinations,
          peakCandidateCount: candidateSequences.length,
          computeMs: Date.now() - t0
        };
      }

      var scCtx = baseCtx;
      var choices = new Array(k);
      var tmp = idx;
      for (var qi = 0; qi < k; qi++) {
        var optIdx = tmp % radices[qi];
        tmp = Math.floor(tmp / radices[qi]);
        choices[qi] = optIdx;
        var q = validQuestions[qi];
        scCtx = applyOptionToCtx(scCtx, q.member, q.options[optIdx]);
      }

      var sol = enumerateRoutes(scCtx, enumOpts);
      var byKey = {};
      sol.feasible.forEach(function (r) { byKey[r.routeKey] = r; });
      if (sol.feasible.length > 0) anyFeasible = true;
      if (sol.unknownData.length > 0) {
        anyUnknown = true;
        if (sampleUnknownReasons.length < 3) sampleUnknownReasons.push(sol.unknownData[0].eval.reason);
      }
      if (sol.infeasible.length > 0 && sampleInfeasibleReasons.length < 3) {
        sampleInfeasibleReasons.push(sol.infeasible[0].eval.reason);
      }
      scenarios.push({
        index: idx,
        choices: choices,
        ctx: scCtx,
        feasible: sol.feasible,
        byKey: byKey,
        best: sol.feasible.length > 0 ? sol.feasible[0] : null,
        infeasible: sol.infeasible,
        unknownData: sol.unknownData
      });
    }

    // 全部联合解释均无可行路线：严格区分数据不足与确定无解（覆盖 A03 局部有解而联合无解）
    if (!anyFeasible) {
      return {
        status: anyUnknown ? "insufficient_data" : "infeasible",
        shouldAsk: false,
        criticalMissing: [],
        optionalMissing: optionalMissing,
        rankedQuestions: [],
        deferredQuestions: [],
        topQuestion: null,
        commonBestRoute: null,
        globalCommonCount: 0,
        totalCombinations: totalCombinations,
        peakCandidateCount: candidateSequences.length,
        unknownDataReasons: sampleUnknownReasons,
        infeasibleReasons: sampleInfeasibleReasons,
        computeMs: Date.now() - t0
      };
    }

    // 2) 全局可行交集 ⋂_{s=0..N-1} F(s) 与全局最小最大遗憾共同路线
    var globalCommonKeys = Object.keys(scenarios[0].byKey).filter(function (rk) {
      for (var si = 1; si < scenarios.length; si++) {
        if (!scenarios[si].byKey[rk]) return false;
      }
      return true;
    }).sort();

    var globalCommonBest = null;
    var bestGlobalMaxRegret = Infinity;
    if (globalCommonKeys.length > 0) {
      globalCommonKeys.forEach(function (rk) {
        var maxLoss = 0;
        for (var si = 0; si < scenarios.length; si++) {
          var loss = scenarios[si].best.score - scenarios[si].byKey[rk].score;
          if (loss > maxLoss) maxLoss = loss;
        }
        var cand = scenarios[0].byKey[rk];
        if (maxLoss < bestGlobalMaxRegret - 1e-9 ||
            (Math.abs(maxLoss - bestGlobalMaxRegret) <= 1e-9 && (!globalCommonBest || compareRoutesForCommonTieBreak(cand, globalCommonBest) < 0))) {
          bestGlobalMaxRegret = maxLoss;
          globalCommonBest = cand;
        }
      });
    }

    // 3) 对全部未决问题在所有联合解释上计算可行性分歧、无共同路线数与最小最大遗憾
    var ranked = validQuestions.map(function (q, qi) {
      var feasibilitySplitPairs = 0;
      var noCommonRoutePairs = 0;
      var regretSum = 0;
      var comparablePairs = 0;
      var bestPairDetail = null;

      // 按除 qi 外其余所有问题的选择分组
      var groups = {};
      for (var si = 0; si < scenarios.length; si++) {
        var ch = scenarios[si].choices;
        var gk = "";
        for (var oj = 0; oj < k; oj++) {
          if (oj !== qi) gk += ch[oj] + ",";
        }
        if (!groups[gk]) groups[gk] = [];
        groups[gk][ch[qi]] = scenarios[si];
      }

      var groupKeys = Object.keys(groups);
      for (var gi = 0; gi < groupKeys.length; gi++) {
        var grp = groups[groupKeys[gi]];
        var scA = grp[0];
        var scB = grp[1];
        var feasibleInGrp = grp.filter(function (sc) { return sc && sc.feasible.length > 0; });

        if (feasibleInGrp.length === 0) {
          continue; // 全无解不加分
        }
        if (feasibleInGrp.length < grp.length) {
          feasibilitySplitPairs += 1;
          if (!bestPairDetail || bestPairDetail.kind !== "feasibility_split") {
            bestPairDetail = {
              kind: "feasibility_split",
              branchA: scA,
              branchB: scB,
              minimaxRegret: null
            };
          }
          continue;
        }

        // 所有分支都有解：求本组各选项可行集的交集
        var commonKeys = Object.keys(grp[0].byKey).filter(function (rk) {
          for (var oi = 1; oi < grp.length; oi++) {
            if (!grp[oi].byKey[rk]) return false;
          }
          return true;
        });

        if (commonKeys.length === 0) {
          noCommonRoutePairs += 1;
          if (!bestPairDetail || (bestPairDetail.kind !== "feasibility_split" && bestPairDetail.kind !== "no_common")) {
            bestPairDetail = {
              kind: "no_common",
              branchA: scA,
              branchB: scB,
              minimaxRegret: null
            };
          }
          continue;
        }

        var minRegret = Infinity;
        var bestCommonKey = commonKeys[0];
        commonKeys.forEach(function (rk) {
          var maxLoss = 0;
          for (var oi = 0; oi < grp.length; oi++) {
            var loss = grp[oi].best.score - grp[oi].byKey[rk].score;
            if (loss > maxLoss) maxLoss = loss;
          }
          if (maxLoss < minRegret) {
            minRegret = maxLoss;
            bestCommonKey = rk;
          }
        });
        regretSum += minRegret;
        comparablePairs += 1;
        if (!bestPairDetail || (bestPairDetail.kind === "regret" && minRegret > (bestPairDetail.minimaxRegret || 0))) {
          bestPairDetail = {
            kind: "regret",
            branchA: scA,
            branchB: scB,
            bestCommonRoute: scA.byKey[bestCommonKey],
            minimaxRegret: Number(minRegret.toFixed(6))
          };
        }
      }

      var avgRegret = comparablePairs > 0 ? Number((regretSum / comparablePairs).toFixed(6)) : 0;
      var branchAPreview = bestPairDetail ? bestPairDetail.branchA.best : scenarios[0].best;
      var branchBPreview = bestPairDetail ? bestPairDetail.branchB.best : (scenarios[1] ? scenarios[1].best : null);
      var explanation = buildQuestionExplanation(q, bestPairDetail, avgRegret, regretThreshold);

      return {
        id: q.id,
        member: q.member,
        prompt: q.prompt,
        evidence: q.evidence,
        options: q.options,
        metrics: {
          feasibilitySplitPairs: feasibilitySplitPairs,
          noCommonRoutePairs: noCommonRoutePairs,
          avgMinimaxRegret: avgRegret,
          comparablePairs: comparablePairs
        },
        branchAPreview: branchAPreview,
        branchBPreview: branchBPreview,
        branchAFailReason: bestPairDetail && !bestPairDetail.branchA.best
          ? (bestPairDetail.branchA.infeasible[0] ? bestPairDetail.branchA.infeasible[0].eval.reason : "无可行路线")
          : null,
        branchBFailReason: bestPairDetail && !bestPairDetail.branchB.best
          ? (bestPairDetail.branchB.infeasible[0] ? bestPairDetail.branchB.infeasible[0].eval.reason : "无可行路线")
          : null,
        explanation: explanation
      };
    });

    // 4) 排序：优先消除硬约束风险（feasibilitySplit > noCommonRoute > avgMinimaxRegret），稳定 ID 破平
    ranked.sort(function (a, b) {
      if (b.metrics.feasibilitySplitPairs !== a.metrics.feasibilitySplitPairs) {
        return b.metrics.feasibilitySplitPairs - a.metrics.feasibilitySplitPairs;
      }
      if (b.metrics.noCommonRoutePairs !== a.metrics.noCommonRoutePairs) {
        return b.metrics.noCommonRoutePairs - a.metrics.noCommonRoutePairs;
      }
      if (b.metrics.avgMinimaxRegret !== a.metrics.avgMinimaxRegret) {
        return b.metrics.avgMinimaxRegret - a.metrics.avgMinimaxRegret;
      }
      return String(a.id).localeCompare(String(b.id));
    });

    // 5) 全局免问判定：仅当全局共同交集非空且全局最小最大遗憾 < 阈值时免打断；无共同解时必追问且 commonBestRoute === null
    var hasGlobalSafeRoute = globalCommonKeys.length > 0 && bestGlobalMaxRegret < regretThreshold;
    var shouldAsk = !hasGlobalSafeRoute;

    return {
      status: shouldAsk ? "needs_clarification" : "no_interruption_needed",
      shouldAsk: shouldAsk,
      regretThreshold: regretThreshold,
      globalMaxRegret: globalCommonKeys.length > 0 ? Number(bestGlobalMaxRegret.toFixed(6)) : null,
      criticalMissing: [],
      optionalMissing: optionalMissing,
      rankedQuestions: ranked,
      deferredQuestions: [],
      topQuestion: shouldAsk ? ranked[0] : null,
      commonBestRoute: globalCommonBest,
      globalCommonCount: globalCommonKeys.length,
      totalCombinations: totalCombinations,
      peakCandidateCount: candidateSequences.length,
      computeMs: Date.now() - t0
    };
  }

  function buildQuestionExplanation(q, detail, avgRegret, threshold) {
    if (!detail) return "当前数据下该问题未产生可比较分支。";
    var optA = q.options[0].label || "选项 A";
    var optB = q.options[1].label || "选项 B";

    if (detail.kind === "feasibility_split") {
      var hasA = Boolean(detail.branchA.best);
      var okLabel = hasA ? optA : optB;
      var failLabel = hasA ? optB : optA;
      var failSc = hasA ? detail.branchB : detail.branchA;
      var okRoute = hasA ? detail.branchA.best : detail.branchB.best;
      var crossEval = evaluateRoute(okRoute.seqIds, failSc.ctx);
      return "选「" + okLabel + "」有可行路线，但选「" + failLabel + "」会导致无解（" + (crossEval.reason || "超出硬条件") + "），必须先确认。";
    }
    if (detail.kind === "no_common") {
      return "「" + optA + "」与「" + optB + "」不存在共同可行路线，必须确认后才能选路。";
    }
    if (avgRegret < threshold) {
      return "两种理解下都会选择同一条最优路线（最大效用损失 " + avgRegret.toFixed(2) + " < 阈值 " + threshold + "），暂不打断大家。";
    }
    var rA = detail.branchA.best;
    var rB = detail.branchB.best;
    var crossB = evaluateRoute(rA.seqIds, detail.branchB.ctx);
    var extra = crossB.status === "infeasible" && crossB.overtimeMin
      ? ("若按「" + optB + "」，方案 A 会超时 " + crossB.overtimeMin + " 分钟；")
      : "";
    return extra + "不同回答会改变最优路线（保守共同方案最大效用损失 " + avgRegret.toFixed(2) + "），优先确认这一句。";
  }

  /* -------------------------------------------------------------------
   * 7. 「替谁争取一站」：在保持全部硬约束下尝试提升指定成员偏好覆盖
   * ------------------------------------------------------------------- */
  function fightForMemberPref(baseCtx, memberId, prefTag, currentRoute, opts) {
    var sol = enumerateRoutes(baseCtx, opts);
    var matching = sol.feasible.filter(function (r) {
      return Boolean(r.tagUnion && r.tagUnion[prefTag]);
    });
    if (matching.length === 0) {
      return {
        ok: false,
        reason: "在保留全部成员硬性限制的前提下，当前候选地点中没有可同时满足「" + prefTag + "」的可行路线。",
        candidateRoute: null
      };
    }
    var best = matching[0];
    var costDelta = (best.costFen != null && currentRoute && currentRoute.costFen != null)
      ? (best.costFen - currentRoute.costFen)
      : null;
    var returnDelta = (currentRoute && typeof currentRoute.returnMin === "number")
      ? (best.returnMin - currentRoute.returnMin)
      : null;
    return {
      ok: true,
      candidateRoute: best,
      costDeltaFen: costDelta,
      returnDeltaMin: returnDelta,
      tradeoffText: "可满足「" + prefTag + "」且全部硬约束仍成立" +
        (returnDelta != null && returnDelta !== 0 ? ("，返程" + (returnDelta > 0 ? "延后 " + returnDelta : "提前 " + (-returnDelta)) + " 分钟") : "") +
        (costDelta != null && costDelta !== 0 ? ("，人均费用" + (costDelta > 0 ? "增加 " + fen2yuan(costDelta) : "减少 " + fen2yuan(-costDelta))) : "") + "。"
    };
  }

  /* -------------------------------------------------------------------
   * 8. 动态重排与版本撤销（保留已完成站与锁定站）
   * ------------------------------------------------------------------- */
  function replanRoute(baseCtx, currentRoute, overrides, opts) {
    var nextCtx = applyOptionToCtx(baseCtx, null, null);
    if (overrides) {
      if (typeof overrides.returnByMin === "number") nextCtx.returnByMin = overrides.returnByMin;
      if (typeof overrides.departLastByMin === "number") nextCtx.departLastByMin = overrides.departLastByMin;
      if (Array.isArray(overrides.completedStops)) nextCtx.completedStops = cloneDeep(overrides.completedStops);
      if (Array.isArray(overrides.lockedStopIds)) nextCtx.lockedStopIds = overrides.lockedStopIds.slice();
      if (typeof overrides.spentTotalFen === "number" && isFinite(overrides.spentTotalFen)) {
        nextCtx.spentTotalFen = Math.max(0, Math.round(overrides.spentTotalFen));
      }
    }
    var sol = enumerateRoutes(nextCtx, opts);
    if (sol.feasible.length === 0) {
      return {
        ok: false,
        status: sol.unknownData.length > 0 ? "insufficient_data" : "infeasible",
        reason: sol.infeasible[0] ? sol.infeasible[0].eval.reason : "当前条件下无可行替代路线",
        route: null
      };
    }
    // 尽量少改动原站点：按 (改动站数 ASC, 评分 DESC) 排序
    var oldSet = {};
    (currentRoute ? currentRoute.seqIds : []).forEach(function (id) { oldSet[id] = true; });
    sol.feasible.sort(function (a, b) {
      var diffA = countRouteDiff(oldSet, a.seqIds);
      var diffB = countRouteDiff(oldSet, b.seqIds);
      if (diffA !== diffB) return diffA - diffB;
      return b.score - a.score;
    });
    return {
      ok: true,
      status: "feasible",
      route: sol.feasible[0],
      changedStops: countRouteDiff(oldSet, sol.feasible[0].seqIds)
    };
  }

  function countRouteDiff(oldSet, newSeq) {
    var kept = 0;
    newSeq.forEach(function (id) { if (oldSet[id]) kept++; });
    var oldSize = Object.keys(oldSet).length;
    return Math.max(oldSize - kept, newSeq.length - kept);
  }

  /* -------------------------------------------------------------------
   * 9. 本地规则语义提取器（用于离线/拒绝云端/对照组基线）
   * ------------------------------------------------------------------- */
  var CN_NUM = { "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "十一": 11, "十二": 12 };

  function parseChineseHour(str, periodHint) {
    var h = /^\d+$/.test(str) ? parseInt(str, 10) : (CN_NUM[str] || NaN);
    if (isNaN(h) || h < 0 || h > 23) return null;
    var p = periodHint || "";
    if (/下午|傍晚|晚上|今晚|明晚/.test(p) && h >= 1 && h <= 11) h += 12;
    else if (/中午/.test(p) && h >= 1 && h <= 5) h += 12;
    return h;
  }

  function parseMemberUtterancesLocal(memberInputs, context) {
    context = context || {};
    var defaultPeriod = context.timePeriod || ""; // e.g. "下午"
    var facts = [];
    var questions = [];
    var missing = [];
    var conflicts = [];
    var qIdx = 0;

    var hardExclByTag = {};
    var prefByTag = {};

    (memberInputs || []).forEach(function (item) {
      var mid = String(item.member || item.id || "M");
      var text = String(item.text || "").trim();
      if (!text) return;

      // 1) 硬禁忌：「别安排爬山」「不爬山」「不要漂流」「不去游泳」（排除「最好不」）
      var hardRe = /(?:别安排|不要去|不去|别去|不要|不)(爬山|漂流|游泳|逛街)/g;
      var m;
      while ((m = hardRe.exec(text))) {
        var prefix = text.slice(Math.max(0, m.index - 2), m.index);
        if (/最好|尽量/.test(prefix)) continue;
        facts.push({ member: mid, field: "excludedTag", value: m[1], kind: "hard", evidence: m[0] });
        hardExclByTag[m[1]] = mid;
      }

      // 2) 软禁忌：「最好不爬山」「尽量少走」「最好少走点」
      var softRe = /(?:最好不|尽量不)(爬山|漂流|游泳|逛街)/g;
      while ((m = softRe.exec(text))) {
        facts.push({ member: mid, field: "softExcludedTag", value: m[1], kind: "soft", evidence: m[0] });
      }
      var walkSoft = text.match(/(?:最好|尽量)少走(?:点|一点)?/);
      if (walkSoft) {
        facts.push({ member: mid, field: "lowWalking", value: true, kind: "soft", evidence: walkSoft[0] });
      }

      // 3) 软偏好
      var prefPatterns = [
        { re: /拍江景|看江景|江景/, tag: "江景" },
        { re: /喝咖啡|咖啡/, tag: "咖啡" },
        { re: /拍照|摄影/, tag: "摄影" },
        { re: /美食|小吃|清远鸡|吃点好的/, tag: "美食" },
        { re: /散步|逛公园|公园/, tag: "公园" },
        { re: /温泉|泡温泉/, tag: "温泉" },
        { re: /人文|古迹|博物馆/, tag: "人文" }
      ];
      prefPatterns.forEach(function (pp) {
        var pm = text.match(pp.re);
        if (pm) {
          facts.push({ member: mid, field: "preferTag", value: pp.tag, kind: "soft", evidence: pm[0] });
          prefByTag[pp.tag] = mid;
        }
      });

      // 4) 预算（严格区分个人预算 vs 团队总额，支持数字与中文整十金额）
      function parseYuanAmount(raw) {
        if (/^\d+$/.test(raw)) return parseInt(raw, 10);
        var map10 = { "十": 10, "二十": 20, "三十": 30, "四十": 40, "五十": 50, "六十": 60, "七十": 70, "八十": 80, "九十": 90, "一百": 100, "两百": 200, "三百": 300 };
        return map10[raw] != null ? map10[raw] : NaN;
      }
      var totalBudget = text.match(/(?:大家总共|我们[仨俩几三个人\d]*(?:加起来|总共|一共)|全组(?:总共|预算)?|总共|一共|合计)(?:最多花|最多|不超过|花)?\s*(\d+|(?:[一二两三四五六七八九]?十|[一二三]百))\s*[元块]?/);
      if (totalBudget) {
        var tbYuan = parseYuanAmount(totalBudget[1]);
        if (!isNaN(tbYuan)) {
          facts.push({
            member: mid,
            field: "budgetTotalFen",
            value: tbYuan * 100,
            kind: "hard",
            evidence: totalBudget[0]
          });
        }
      }
      var perBudget = text.match(/(?:人均|每人|我预算|预算不超过|预算)\s*(\d+|(?:[一二两三四五六七八九]?十|[一二三]百))\s*[元块]?/);
      if (perBudget && !/总共|一共|合计|加起来/.test(text.slice(Math.max(0, perBudget.index - 4), perBudget.index + 2))) {
        var pbYuan = parseYuanAmount(perBudget[1]);
        if (!isNaN(pbYuan)) {
          facts.push({
            member: mid,
            field: "budgetPerPersonFen",
            value: pbYuan * 100,
            kind: "hard",
            evidence: perBudget[0]
          });
        }
      }

      // 5) 明确回到集合点时间（支持 16:00 / 四点一刻 / 四点半 / 四点前一定要回到集合点 / 赶回集合的地方）
      var retColon = text.match(/(上午|早上|中午|下午|傍晚|晚上)?\s*(\d{1,2})\s*[:：]\s*(\d{2})\s*(?:前|之前|得|必须|一定要|最迟)?(?:必须|得|一定要)?(?:回到集合点|回集合点|赶回集合(?:点|的地方)|回到|回来|回)/);
      var retCn = text.match(/(上午|早上|中午|下午|傍晚|晚上)?\s*([一二两三四五六七八九十\d]{1,2})\s*点(半|一刻|三刻)?\s*(?:前|之前)?\s*(?:得|必须|一定要|最迟)?\s*(?:回到集合点|回集合点|赶回集合(?:点|的地方)|回到|回来|回)/);
      if (retColon) {
        var ch = parseChineseHour(retColon[2], retColon[1] || defaultPeriod);
        var cmin = parseInt(retColon[3], 10);
        if (ch !== null && cmin >= 0 && cmin <= 59) {
          facts.push({ member: mid, field: "returnByMin", value: ch * 60 + cmin, kind: "hard", evidence: retColon[0] });
        }
      } else if (retCn) {
        var rh = parseChineseHour(retCn[2], retCn[1] || defaultPeriod);
        if (rh !== null) {
          var extraM = retCn[3] === "半" ? 30 : (retCn[3] === "一刻" ? 15 : (retCn[3] === "三刻" ? 45 : 0));
          facts.push({ member: mid, field: "returnByMin", value: rh * 60 + extraM, kind: "hard", evidence: retCn[0] });
        }
      }

      // 6) 二义时间表达（「我下午四点要走」「我四点要走」「4点得走」「16:00要走」）
      var ambRe = /(上午|早上|中午|下午|傍晚|晚上)?\s*([一二两三四五六七八九十\d]{1,2})\s*(?:点(半|一刻)?|[:：](\d{2}))\s*(?:要走|得走|就走|离开)/;
      var am = text.match(ambRe);
      if (am) {
        var period = am[1] || defaultPeriod;
        var ah = parseChineseHour(am[2], period);
        if (ah !== null) {
          var aExtra = am[4] ? parseInt(am[4], 10) : (am[3] === "半" ? 30 : (am[3] === "一刻" ? 15 : 0));
          var aMin = ah * 60 + aExtra;
          qIdx += 1;
          if (!period && ah <= 11) {
            questions.push({
              id: "q" + qIdx,
              member: mid,
              evidence: am[0],
              prompt: "成员 " + mid + " 提到「" + am[0] + "」，是指下午 " + min2hm(aMin + 720) + " 离开末站还是已回集合点？",
              options: [
                { label: formatOptionLabel("departLastByMin", aMin + 720), field: "departLastByMin", value: aMin + 720 },
                { label: formatOptionLabel("returnByMin", aMin + 720), field: "returnByMin", value: aMin + 720 }
              ]
            });
          } else {
            questions.push({
              id: "q" + qIdx,
              member: mid,
              evidence: am[0],
              prompt: min2hm(aMin) + "，成员 " + mid + " 是要从最后一站出发，还是已经回到集合点？",
              options: [
                { label: formatOptionLabel("departLastByMin", aMin), field: "departLastByMin", value: aMin },
                { label: formatOptionLabel("returnByMin", aMin), field: "returnByMin", value: aMin }
              ]
            });
          }
        }
      }
    });

    // 检测显式偏好与硬禁忌冲突
    Object.keys(hardExclByTag).forEach(function (tg) {
      if (prefByTag[tg]) {
        conflicts.push({
          tag: tg,
          hardMember: hardExclByTag[tg],
          prefMember: prefByTag[tg],
          message: "成员 " + hardExclByTag[tg] + " 禁止「" + tg + "」，但成员 " + prefByTag[tg] + " 偏好「" + tg + "」（硬禁忌优先保留）。"
        });
      }
    });

    return {
      mode: "local",
      facts: facts,
      questions: questions,
      missing: missing,
      conflicts: conflicts
    };
  }

  /* -------------------------------------------------------------------
   * 10. 云端 AI 提取结果严格校验器（facts 与 questions.options 复用同一契约）
   * ------------------------------------------------------------------- */
  function validateInterpretPayload(payload, memberInputs) {
    if (!payload || typeof payload !== "object") {
      return { ok: false, reason: "响应不是有效 JSON 对象", data: null };
    }
    var textByMember = {};
    (memberInputs || []).forEach(function (m) {
      textByMember[String(m.member || m.id)] = String(m.text || "");
    });

    var cleanFacts = [];
    var rejectedCount = 0;

    (Array.isArray(payload.facts) ? payload.facts : []).forEach(function (f) {
      if (!f || typeof f !== "object") { rejectedCount++; return; }
      var mid = String(f.member || "");
      var orig = textByMember[mid];
      if (!orig) { rejectedCount++; return; }
      var ev = typeof f.evidence === "string" ? f.evidence.trim() : "";
      if (!ev || orig.indexOf(ev) < 0) { rejectedCount++; return; }
      var validKind = f.field === "excludedTag"
        ? f.kind === "hard"
        : (f.field === "preferTag" || f.field === "softExcludedTag" ? f.kind === "soft" : (f.kind === "hard" || f.kind === "soft"));
      if (!validKind || !isValidFieldValue(f.field, f.value)) {
        rejectedCount++;
        return;
      }
      cleanFacts.push({
        member: mid,
        field: f.field,
        value: f.value,
        kind: f.kind,
        evidence: ev
      });
    });

    var cleanQuestions = [];
    var seenQids = {};
    (Array.isArray(payload.questions) ? payload.questions : []).forEach(function (q, idx) {
      if (!q || typeof q !== "object") { rejectedCount++; return; }
      var mid = String(q.member || "");
      var orig = textByMember[mid];
      var ev = typeof q.evidence === "string" ? q.evidence.trim() : "";
      var qid = String(q.id || ("q" + (idx + 1))).trim();
      if (!orig || !ev || orig.indexOf(ev) < 0 || !qid || seenQids[qid]) { rejectedCount++; return; }
      if (!Array.isArray(q.options) || q.options.length !== 2) { rejectedCount++; return; }
      var o0 = q.options[0], o1 = q.options[1];
      if (!o0 || !o1 || !isValidFieldValue(o0.field, o0.value) || !isValidFieldValue(o1.field, o1.value)) {
        rejectedCount++;
        return;
      }
      if (o0.field === o1.field && o0.value === o1.value) {
        rejectedCount++;
        return;
      }
      seenQids[qid] = true;
      cleanQuestions.push({
        id: qid,
        member: mid,
        evidence: ev,
        prompt: String(q.prompt || ("请确认「" + ev + "」的具体含义：")).slice(0, 120),
        options: [o0, o1].map(function (o) {
          return {
            label: formatOptionLabel(o.field, o.value),
            field: o.field,
            value: o.value
          };
        })
      });
    });

    return {
      ok: true,
      rejectedCount: rejectedCount,
      data: {
        mode: payload.mode === "cloud" ? "cloud" : "local",
        facts: cleanFacts,
        questions: cleanQuestions,
        missing: Array.isArray(payload.missing) ? payload.missing.map(String).slice(0, 8) : []
      }
    };
  }

  return {
    DEFAULT_RETURN_BUFFER_MIN: DEFAULT_RETURN_BUFFER_MIN,
    DEFAULT_REGRET_THRESHOLD: DEFAULT_REGRET_THRESHOLD,
    MAX_CANDIDATE_SPOTS: MAX_CANDIDATE_SPOTS,
    DEFAULT_MAX_COMBINATIONS: DEFAULT_MAX_COMBINATIONS,
    min2hm: min2hm,
    fen2yuan: fen2yuan,
    parseYuanToFenStrict: parseYuanToFenStrict,
    dedupeExtraDelays: dedupeExtraDelays,
    splitSharedCostExact: splitSharedCostExact,
    splitAmountByMemberIds: splitAmountByMemberIds,
    createEmptyLedger: createEmptyLedger,
    addLedgerPayment: addLedgerPayment,
    addLedgerRefund: addLedgerRefund,
    correctLedgerPayment: correctLedgerPayment,
    summarizeExpenseLedger: summarizeExpenseLedger,
    migrateLegacyDraftV3: migrateLegacyDraftV3,
    classifyMissingItems: classifyMissingItems,
    selectCandidatePool: selectCandidatePool,
    generateCandidateSequences: generateCandidateSequences,
    evaluateRoute: evaluateRoute,
    evaluateTripCandidate: evaluateTripCandidate,
    enumerateRoutes: enumerateRoutes,
    verifyRouteIndependent: verifyRouteIndependent,
    applyOptionToCtx: applyOptionToCtx,
    rankClarificationQuestions: rankClarificationQuestions,
    fightForMemberPref: fightForMemberPref,
    replanRoute: replanRoute,
    parseMemberUtterancesLocal: parseMemberUtterancesLocal,
    validateInterpretPayload: validateInterpretPayload
  };
});
