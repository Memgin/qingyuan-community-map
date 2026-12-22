/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v31/review.js
 * 导入审核会话：分人、改稿、删除、合并、重新分配、取消。
 * 确认后才产出 buildConfirmedInput 所需的成员映射与同意记录。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./redact.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v31review = factory(root.Lumina36.contracts, root.Lumina36.v31redact);
  }
})(typeof self !== "undefined" ? self : this, function (C, Redact) {
  "use strict";

  var MAX_MEMBERS = 4;
  var MEMBER_IDS = ["A", "B", "C", "D"];

  function createReviewSession(importSession, options) {
    options = options || {};
    var confirmed = false;
    var consent = null;

    function live() {
      if (confirmed) throw new Error("review_already_confirmed");
      if (importSession.isCancelled()) throw new Error("import_session_cancelled");
    }

    return {
      getItems: function () {
        var lines = importSession.getLines();
        var cluster = importSession.cluster();
        return {
          lines: lines,
          cluster: cluster,
          preview: importSession.buildSubmitPreview(options.nameMap || null)
        };
      },

      /* 聊天截图无法确定发言人时让用户指定：显示 Unknown 组并要求指派 */
      listUnknownSpeakers: function () {
        var cluster = importSession.cluster();
        return cluster.clusters.filter(function (c) { return c.speaker === null; });
      },

      assign: function (sourceLineId, memberId) {
        live();
        if (memberId != null && MEMBER_IDS.indexOf(String(memberId).slice(0, 4)) < 0) {
          return { ok: false, error: C.err("invalid_input", "成员标识只能是 A/B/C/D", false) };
        }
        return importSession.assignSpeaker(sourceLineId, memberId == null ? null : memberId);
      },

      edit: function (sourceLineId, text) {
        live();
        return importSession.updateLineText(sourceLineId, text);
      },

      remove: function (sourceLineId) {
        live();
        return importSession.removeLine(sourceLineId);
      },

      merge: function (sourceLineIds, joinedText) {
        live();
        return importSession.mergeLines(sourceLineIds, joinedText);
      },

      cancel: function () {
        live();
        importSession.cancel();
        confirmed = true; // 会话终结，禁止后续操作
        consent = null;
        return { ok: true };
      },

      isCancelled: function () { return importSession.isCancelled(); },

      /* ---------------- 确认（用户明确同意仅发送脱敏文字） ---------------- */
      confirm: function (consentInput) {
        live();
        if (!consentInput || consentInput.scope !== "interpret_text_only" || consentInput.confirmed !== true) {
          return { ok: false, error: C.err("permission_denied", "未获用户明确同意，不会发送任何内容到云端", false) };
        }
        var res = importSession.buildConfirmedInput(consentInput);
        if (!res.ok) return res;
        confirmed = true;
        consent = { scope: "interpret_text_only", confirmedAt: new Date().toISOString() };
        return res;
      },

      /* 预览用户将看到并需同意的脱敏片段 */
      consentPreview: function () {
        var preview = importSession.buildSubmitPreview(options.nameMap || null);
        return {
          notice: "默认仅保存在本机。确认后仅发送以上已选脱敏文字用于语义提取；原图与音频不会上传。",
          items: preview.items,
          redactionSummary: preview.redactionSummary,
          requiresExplicitConsent: true
        };
      }
    };
  }

  return {
    createReviewSession: createReviewSession,
    MAX_MEMBERS: MAX_MEMBERS,
    MEMBER_IDS: MEMBER_IDS
  };
});
