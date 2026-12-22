/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v31/redact.js
 * 本地脱敏：手机号 / 证件号 / 订单号在进入审核与提交前先遮蔽。
 * 成员姓名可替换为 A/B/C。全部为纯本地计算，无网络。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v31redact = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var PATTERNS = [
    { kind: "phone", re: /1[3-9]\d{9}/g, mask: "[已脱敏手机号]" },
    { kind: "id", re: /\b\d{6}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, mask: "[已脱敏证件号]" },
    { kind: "order", re: /\b[A-Z]{2,5}[-_]?\d{8,}\b/g, mask: "[已脱敏订单号]" },
    { kind: "coord", re: /\b\d{1,3}\.\d{4,}\s*[,，]\s*\d{1,3}\.\d{4,}\b/g, mask: "[已脱敏坐标]" }
  ];

  function redactText(text) {
    if (typeof text !== "string") return { text: "", hits: [] };
    var out = text;
    var hits = [];
    PATTERNS.forEach(function (p) {
      p.re.lastIndex = 0;
      var count = 0;
      out = out.replace(p.re, function () {
        count++;
        return p.mask;
      });
      if (count > 0) hits.push({ kind: p.kind, count: count });
    });
    return { text: out, hits: hits };
  }

  /* 成员姓名 → A/B/C 化名。nameMap: { "王小明": "A", ... }。
   * 未登记的名字不做猜测替换（来源不明不能自动合并）。 */
  function pseudonymize(text, nameMap) {
    if (typeof text !== "string") return { text: "", replaced: [] };
    var out = text;
    var replaced = [];
    var entries = [];
    if (nameMap && typeof nameMap === "object") {
      Object.keys(nameMap).forEach(function (real) {
        if (real && typeof nameMap[real] === "string" && nameMap[real]) {
          entries.push({ real: real, alias: nameMap[real] });
        }
      });
    }
    entries.sort(function (a, b) { return b.real.length - a.real.length; });
    entries.forEach(function (e) {
      var idx = out.indexOf(e.real);
      if (idx >= 0) {
        out = out.split(e.real).join(e.alias);
        replaced.push({ real: e.real, alias: e.alias });
      }
    });
    return { text: out, replaced: replaced };
  }

  /* 审核预览：返回将提交的脱敏片段（不包含原图 / 音频引用） */
  function buildPreview(lineItems, nameMap) {
    var preview = (lineItems || []).map(function (li) {
      var r1 = pseudonymize(String(li.text || ""), nameMap);
      var r2 = redactText(r1.text);
      return {
        sourceLineId: li.sourceLineId,
        speaker: li.speaker || null,
        text: r2.text,
        redactionHits: r2.hits,
        nameReplaced: r1.replaced
      };
    });
    var allHits = {};
    preview.forEach(function (p) {
      p.redactionHits.forEach(function (h) {
        allHits[h.kind] = (allHits[h.kind] || 0) + h.count;
      });
    });
    return { items: preview, redactionSummary: allHits };
  }

  return {
    redactText: redactText,
    pseudonymize: pseudonymize,
    buildPreview: buildPreview,
    PATTERNS: PATTERNS
  };
});
