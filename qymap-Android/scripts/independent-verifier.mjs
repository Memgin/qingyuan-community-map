/**
 * 完全独立的路线硬条件校验器（严禁调用 lumina-v3-engine.js 中的任何函数）
 * 从原始约束、点位属性、边矩阵和有序站点列表从头重算时间、费用、禁忌、锁定项与已完成前缀。
 */
export function verifyRouteStandalone(seqIds, rawSpec) {
  const errors = [];
  if (!Array.isArray(seqIds) || seqIds.length === 0) {
    return { valid: false, status: "infeasible", errors: ["空路线"] };
  }
  const {
    spotsById = {},
    edges = {},
    meetingSpotId,
    startMin,
    returnBufferMin = 5,
    members = [],
    lockedStopIds = [],
    completedStops = [],
    groupBudgetTotalFen = null,
    spentTotalFen = 0,
    returnByMin = null,
    departLastByMin = null
  } = rawSpec || {};

  if (meetingSpotId == null) return { valid: false, status: "unknown_data", errors: ["缺少集合点"] };
  if (typeof startMin !== "number" || !Number.isFinite(startMin)) {
    return { valid: false, status: "unknown_data", errors: ["缺少出发时间"] };
  }

  // 1. 锁定项核验
  for (const lid of lockedStopIds) {
    if (!seqIds.includes(String(lid))) errors.push(`缺少锁定站 ${lid}`);
  }

  // 2. 已完成前缀核验
  for (let i = 0; i < completedStops.length; i++) {
    if (String(seqIds[i]) !== String(completedStops[i].spotId)) {
      errors.push(`已完成前缀第 ${i + 1} 站被破坏`);
    }
  }

  // 3. 汇总硬限制
  const hardExcl = new Set();
  let strictPerPersonBudget = Infinity;
  let strictReturnBy = typeof returnByMin === "number" ? returnByMin : Infinity;
  let strictDepartLastBy = typeof departLastByMin === "number" ? departLastByMin : Infinity;

  for (const mb of members) {
    for (const ex of (mb.hardExcl || [])) hardExcl.add(ex);
    if (typeof mb.budgetFen === "number" && Number.isFinite(mb.budgetFen)) {
      strictPerPersonBudget = Math.min(strictPerPersonBudget, mb.budgetFen);
    }
    if (typeof mb.returnByMin === "number" && Number.isFinite(mb.returnByMin)) {
      strictReturnBy = Math.min(strictReturnBy, mb.returnByMin);
    }
    if (typeof mb.departLastByMin === "number" && Number.isFinite(mb.departLastByMin)) {
      strictDepartLastBy = Math.min(strictDepartLastBy, mb.departLastByMin);
    }
  }

  // 4. 逐站从头重算时间与费用
  let t = startMin;
  let prev = String(meetingSpotId);
  let perPersonCost = 0;
  let sharedCost = 0;
  let costUnknown = false;
  const seen = new Set();

  for (let i = 0; i < seqIds.length; i++) {
    const sid = String(seqIds[i]);
    if (seen.has(sid)) { errors.push(`重复站点 ${sid}`); continue; }
    seen.add(sid);
    const sp = spotsById[sid];
    if (!sp) return { valid: false, status: "unknown_data", errors: [`站点数据缺失 ${sid}`] };

    for (const tg of (sp.tags || [])) {
      if (hardExcl.has(tg)) errors.push(`${sp.name} 触发硬禁忌 ${tg}`);
    }

    if (i < completedStops.length) {
      t = completedStops[i].departMin;
      prev = sid;
      continue;
    }

    const e = edges[`${prev}->${sid}`];
    if (!e || typeof e.minutes !== "number" || !Number.isFinite(e.minutes) || e.minutes < 0) {
      return { valid: false, status: "unknown_data", errors: [`缺少通行边 ${prev}->${sid}`] };
    }
    let arrive = t + e.minutes;
    if (sp.appointmentMin != null) {
      if (arrive > sp.appointmentMin) errors.push(`${sp.name} 预约迟到`);
      arrive = Math.max(arrive, sp.appointmentMin);
    } else if (Array.isArray(sp.openWindow) && sp.openWindow.length === 2) {
      if (arrive < sp.openWindow[0]) arrive = sp.openWindow[0];
    }
    const stay = typeof sp.minStayMin === "number" ? sp.minStayMin : 45;
    const depart = arrive + stay;
    if (Array.isArray(sp.openWindow) && sp.openWindow.length === 2 && depart > sp.openWindow[1]) {
      errors.push(`${sp.name} 超出营业时间`);
    }
    const c = typeof sp.costMaxFen === "number" ? sp.costMaxFen : (typeof sp.costFen === "number" ? sp.costFen : null);
    if (c === null) costUnknown = true;
    else perPersonCost += c;
    if (typeof sp.sharedCostFen === "number" && sp.sharedCostFen > 0) sharedCost += sp.sharedCostFen;

    t = depart;
    prev = sid;
  }

  const lastDepartMin = t;
  const memberCount = Math.max(1, members.length);
  const memberSpentSum = members.reduce((acc, mb) => acc + ((typeof mb.spentFen === "number" && Number.isFinite(mb.spentFen) && mb.spentFen > 0) ? Math.round(mb.spentFen) : 0), 0);
  const effectiveSpentTotal = Math.max(Math.round(spentTotalFen || 0), memberSpentSum);
  const remainingGroupCost = sharedCost + perPersonCost * memberCount;
  const totalGroupCost = effectiveSpentTotal + remainingGroupCost;

  // 独立精确整数分摊校验（B04 & B05）
  const splitExact = (amt, n) => {
    const base = Math.floor(amt / n);
    const rem = amt % n;
    return Array.from({ length: n }, (_, idx) => base + (idx < rem ? 1 : 0));
  };
  const sharedSlices = splitExact(sharedCost, memberCount);
  const spentSlices = memberSpentSum > 0
    ? members.map((mb) => (typeof mb.spentFen === "number" && Number.isFinite(mb.spentFen) && mb.spentFen > 0) ? Math.round(mb.spentFen) : 0)
    : splitExact(effectiveSpentTotal, memberCount);

  for (let mi = 0; mi < members.length; mi++) {
    const mb = members[mi];
    if (typeof mb.budgetFen === "number" && Number.isFinite(mb.budgetFen)) {
      if (costUnknown) return { valid: false, status: "unknown_data", errors: ["预算校验缺少费用数据"] };
      const ownTotal = (spentSlices[mi] || 0) + (sharedSlices[mi] || 0) + perPersonCost;
      if (ownTotal > mb.budgetFen) {
        errors.push(`成员 ${mb.id || mi} 个人累计 ${ownTotal} 超个人预算 ${mb.budgetFen}`);
      }
    }
  }
  const effectivePerPerson = perPersonCost + Math.ceil((effectiveSpentTotal + sharedCost) / memberCount);
  if (typeof groupBudgetTotalFen === "number" && Number.isFinite(groupBudgetTotalFen)) {
    if (costUnknown) return { valid: false, status: "unknown_data", errors: ["团队总预算校验缺少费用数据"] };
    if (totalGroupCost > groupBudgetTotalFen) errors.push(`团队总费用 ${totalGroupCost} 超总预算 ${groupBudgetTotalFen}`);
  }
  if (Number.isFinite(strictDepartLastBy) && lastDepartMin > strictDepartLastBy) {
    errors.push(`末站离站 ${lastDepartMin} 超限 ${strictDepartLastBy}`);
  }

  const retEdge = edges[`${prev}->${meetingSpotId}`];
  if (!retEdge || typeof retEdge.minutes !== "number" || !Number.isFinite(retEdge.minutes)) {
    return { valid: false, status: "unknown_data", errors: [`缺少返程边 ${prev}->${meetingSpotId}`] };
  }
  const returnMin = lastDepartMin + retEdge.minutes + returnBufferMin;
  if (Number.isFinite(strictReturnBy) && returnMin > strictReturnBy) {
    errors.push(`返程时间 ${returnMin} 超限 ${strictReturnBy}`);
  }

  return {
    valid: errors.length === 0,
    status: errors.length === 0 ? "feasible" : "infeasible",
    errors,
    computed: { lastDepartMin, returnMin, totalGroupCost, effectivePerPerson }
  };
}
