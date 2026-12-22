/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v32/room-view.js
 * 房间视图模型（纯逻辑，供 WebView 视图层渲染）：
 * 主持人视图（邀请码/复制、全员进度、追问登记、发布）与成员视图（本人输入、定向回答）。
 * 视图层只消费此处产出的模型；私密字段绝不进入他人视图。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v32view = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  function hostView(snapshot, invite) {
    if (!snapshot || snapshot.role !== "host") return null;
    return {
      kind: "host",
      roomId: snapshot.roomId,
      revision: snapshot.revision,
      inviteCode: invite && invite.inviteCode || null,
      inviteCopyText: invite && invite.inviteCode
        ? "同行房间邀请码：" + invite.inviteCode + "（打开「同行房间」输入加入，2–4 人）"
        : null,
      privateModeDisabledReason: snapshot.privateModeEnabled ? null :
        "私密模式未启用：服务端尚未配置可信纯求解内核，无法在不向主持人暴露原文的情况下校验可行性。",
      memberProgress: (snapshot.members || []).map(function (m) {
        return { memberId: m.memberId, role: m.role, hasInput: m.hasInput === true };
      }),
      myInputText: (snapshot.members || []).filter(function (m) { return m.memberId === snapshot.memberId; })
        .map(function (m) { return m.myInput ? m.myInput.text : ""; })[0] || "",
      openQuestions: (snapshot.questions || []).filter(function (q) { return q.status === "open"; })
        .map(function (q) { return { questionId: q.id, targetMemberId: q.targetMemberId }; }),
      answeredQuestions: (snapshot.questions || []).filter(function (q) { return q.status === "answered"; })
        .map(function (q) { return { questionId: q.id, answeredBy: q.answer ? q.answer.memberId : null, field: q.answer ? q.answer.field : null }; }),
      publishedProposal: snapshot.publishedProposal || null,
      canPublish: true,
      canClose: true
    };
  }

  function memberView(snapshot) {
    if (!snapshot || snapshot.role !== "member") return null;
    var myOpenQuestion = (snapshot.questions || []).find(function (q) {
      return q.status === "open" && q.targetMemberId === snapshot.memberId && q.options;
    });
    return {
      kind: "member",
      roomId: snapshot.roomId,
      revision: snapshot.revision,
      myInput: snapshot.members && snapshot.members.some(function (m) { return m.memberId === snapshot.memberId && m.myInput; })
        ? snapshot.members.find(function (m) { return m.memberId === snapshot.memberId; }).myInput
        : null,
      othersHaveInput: (snapshot.members || []).filter(function (m) { return m.memberId !== snapshot.memberId && m.hasInput; }).length,
      /* 关键脱敏规则：成员视图只显示他人「已提交」状态，绝无他人内容 */
      pendingQuestion: myOpenQuestion ? {
        questionId: myOpenQuestion.id,
        prompt: myOpenQuestion.prompt,
        options: (myOpenQuestion.options || []).map(function (o) {
          return { optionId: o.optionId, label: o.label };
        })
      } : null,
      publishedProposal: snapshot.publishedProposal || null
    };
  }

  function buildView(snapshot, invite) {
    if (!snapshot) return { kind: "empty", reason: "no_snapshot" };
    var v = snapshot.role === "host" ? hostView(snapshot, invite) : memberView(snapshot);
    if (!v) v = { kind: "empty", reason: "unknown_role" };
    v.errorsAllowedStates = ["loading", "empty", "failed", "retry", "cancelled"];
    return v;
  }

  /* 邀请码展示：随机、限时、可撤销；不可代替成员身份 */
  function inviteCard(inviteInfo) {
    if (!inviteInfo || !inviteInfo.inviteCode) return null;
    return {
      code: inviteInfo.inviteCode,
      expiresAt: inviteInfo.expiresAt || null,
      canRevoke: true,
      note: "邀请码仅用于加入房间，不能代替成员身份；过期或撤销后需主持人重新生成。",
      copyText: "同行房间邀请码：" + inviteInfo.inviteCode
    };
  }

  return {
    buildView: buildView,
    inviteCard: inviteCard,
    hostView: hostView,
    memberView: memberView
  };
});
