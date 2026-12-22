/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/shared/host.js
 * Host 适配层：连接既有「只问一句」控制器（lumina-v3-ui.js）与旧引擎。
 * 规则：
 *  - 只通过受控方法传入已确认数据（submitExternalMembers 等新增受控入口），
 *    禁止直接修改 getState() 返回值、禁止模拟按钮点击。
 *  - snapshot() 返回深拷贝只读快照。
 *  - 过期回调（requestSeq 不匹配）一律丢弃。
 *  - 能力缺失时返回 capability_unconfigured，不伪造成功。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.host = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function Host(options) {
    options = options || {};
    this._ui = options.ui || (typeof window !== "undefined" ? window.LuminaV3UI : null) || null;
    this._engine = options.engine || (typeof window !== "undefined" ? window.LuminaV3Engine : null) || null;
    this._now = options.now || function () { return new Date().toISOString(); };
    this._setTimeout = options.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
    this._clearTimeout = options.clearTimeout || (typeof clearTimeout === "function" ? clearTimeout : null);
    this._subscribers = [];
    this._pollTimer = null;
    this._lastPollSignature = null;
    this._requestSeq = 0;
    this._disposed = false;
  }

  Host.prototype.getCapabilities = function () {
    return {
      hostBridge: Boolean(this._ui && typeof this._ui.getState === "function"),
      submitExternalMembers: Boolean(this._ui && typeof this._ui.submitExternalMembers === "function"),
      finalRouteSnapshot: Boolean(this._ui && typeof this._ui.getFinalRouteSnapshot === "function"),
      runParse: Boolean(this._ui && typeof this._ui.runParse === "function"),
      runClarify: Boolean(this._ui && typeof this._ui.runClarify === "function"),
      chooseOption: Boolean(this._ui && typeof this._ui.chooseOption === "function"),
      verifyFinalRoute: Boolean(this._ui && typeof this._ui.verifyFinalRoute === "function"),
      undoLastStep: Boolean(this._ui && typeof this._ui.undoLastStep === "function"),
      projectToMainMap: Boolean(this._ui && typeof this._ui.projectToMainMap === "function"),
      pureEngine: Boolean(this._engine && typeof this._engine.evaluateRoute === "function")
    };
  };

  Host.prototype._require = function (cap) {
    var caps = this.getCapabilities();
    return Boolean(caps[cap]);
  };

  /* ---------------- 只读快照 ---------------- */
  Host.prototype.snapshot = function () {
    if (!this._require("hostBridge")) return null;
    var raw = this._ui.getState();
    if (!raw || typeof raw !== "object") return null;
    return JSON.parse(JSON.stringify({
      open: raw.open === true,
      step: raw.step,
      tripId: raw.tripId,
      inputRevision: raw.inputRevision,
      startMin: raw.startMin,
      meetingName: raw.meetingName,
      members: raw.members,
      facts: raw.facts,
      questions: raw.questions,
      decision: raw.decision,
      finalRoute: raw.finalRoute,
      routeStale: raw.routeStale === true
    }));
  };

  /* ---------------- 订阅（低频轮询快照签名） ---------------- */
  Host.prototype.subscribe = function (listener) {
    if (typeof listener !== "function") return null;
    var token = { id: "sub_" + Math.random().toString(16).slice(2) + "_" + this._subscribers.length };
    this._subscribers.push({ token: token, fn: listener });
    this._ensurePoll();
    return token;
  };

  Host.prototype.unsubscribe = function (token) {
    var before = this._subscribers.length;
    this._subscribers = this._subscribers.filter(function (s) { return s.token !== token; });
    if (!this._subscribers.length) this._stopPoll();
    return this._subscribers.length < before;
  };

  Host.prototype._ensurePoll = function () {
    if (this._disposed || this._pollTimer || !this._setTimeout || !this._require("hostBridge")) return;
    var self = this;
    var tick = function () {
      self._pollTimer = null;
      if (self._disposed || !self._subscribers.length) return;
      try {
        var snap = self.snapshot();
        var sig = snap ? JSON.stringify([snap.open, snap.step, snap.inputRevision, snap.routeStale]) : "none";
        if (sig !== self._lastPollSignature) {
          self._lastPollSignature = sig;
          self._subscribers.forEach(function (s) {
            try { s.fn(snap); } catch (e) { /* 单个订阅者异常不阻塞其他订阅者 */ }
          });
        }
      } catch (e) { /* 快照失败下一轮重试 */ }
      self._pollTimer = self._setTimeout(tick, 800);
    };
    this._pollTimer = this._setTimeout(tick, 300);
  };

  Host.prototype._stopPoll = function () {
    if (this._pollTimer && this._clearTimeout) {
      this._clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
    this._lastPollSignature = null;
  };

  /* ---------------- 提交已确认成员输入（受控入口） ----------------
   * members: [{ id, text }] 1..4 人；text 必须为用户在审核页确认过的原话。
   * 返回 { ok } 或 { ok:false, error:统一错误 }。
   */
  Host.prototype.submitInput = function (members) {
    if (!this._require("submitExternalMembers")) {
      return { ok: false, error: { code: "capability_unconfigured", safeMessage: "受控输入入口未接入（旧控制器无 submitExternalMembers）", retryable: false, traceId: "host_" + Date.now() } };
    }
    if (!Array.isArray(members) || members.length < 1 || members.length > 4) {
      return { ok: false, error: { code: "invalid_input", safeMessage: "成员数量必须为 1..4", retryable: false, traceId: "host_" + Date.now() } };
    }
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      if (!m || typeof m.text !== "string" || !m.text.trim()) {
        return { ok: false, error: { code: "invalid_input", safeMessage: "第 " + (i + 1) + " 位成员文本为空", retryable: false, traceId: "host_" + Date.now() } };
      }
    }
    var seqAtStart = this._requestSeq;
    var res = this._ui.submitExternalMembers(members.map(function (m) {
      return { id: String(m.id), text: String(m.text) };
    }));
    if (seqAtStart !== this._requestSeq) return { ok: false, stale: true };
    return res === true || (res && res.ok) ? { ok: true } : { ok: false, error: res && res.error ? res.error : { code: "invalid_input", safeMessage: "控制器拒绝该输入", retryable: false, traceId: "host_" + Date.now() } };
  };

  /* ---------------- 触发解析 / 追问（映射既有 runParse / runClarify） ---------------- */
  Host.prototype.requestParse = function () {
    if (!this._require("runParse")) return { ok: false, error: { code: "capability_unconfigured", safeMessage: "解析入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    var seqAtStart = this._requestSeq;
    this._ui.runParse();
    return seqAtStart === this._requestSeq ? { ok: true } : { ok: false, stale: true };
  };

  Host.prototype.requestClarify = function () {
    if (!this._require("runClarify")) return { ok: false, error: { code: "capability_unconfigured", safeMessage: "追问入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    this._ui.runClarify();
    return { ok: true };
  };

  Host.prototype.chooseOption = function (optIdx) {
    if (!this._require("chooseOption")) return { ok: false, error: { code: "capability_unconfigured", safeMessage: "选项入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    var idx = Number(optIdx);
    if (idx !== 0 && idx !== 1) return { ok: false, error: { code: "invalid_input", safeMessage: "optIdx 必须为 0 或 1", retryable: false, traceId: "host_" + Date.now() } };
    this._ui.chooseOption(idx);
    return { ok: true };
  };

  /* ---------------- 请求重排（复用旧引擎纯函数逐案校验） ----------------
   * ctx 需符合 evaluateRoute 输入契约。本方法只做纯函数计算，不改控制器状态。
   */
  Host.prototype.requestReplan = function (seqIds, ctx) {
    if (!this._require("pureEngine")) {
      return { ok: false, error: { code: "capability_unconfigured", safeMessage: "旧引擎未加载，无法重排", retryable: false, traceId: "host_" + Date.now() } };
    }
    try {
      var result = this._engine.replanRoute(seqIds, ctx);
      return { ok: true, result: result };
    } catch (e) {
      return { ok: false, error: { code: "infeasible", safeMessage: "重排计算失败", retryable: false, traceId: "host_" + Date.now() } };
    }
  };

  /* ---------------- 确认建议（映射 verifyFinalRoute / chooseOption / projectToMainMap） ---------------- */
  Host.prototype.confirmProposal = function (proposal) {
    if (!proposal || typeof proposal !== "object" || !proposal.optionRef) {
      return { ok: false, error: { code: "invalid_input", safeMessage: "建议缺少 optionRef，无法映射到既有确认入口", retryable: false, traceId: "host_" + Date.now() } };
    }
    return this.chooseOption(proposal.optionRef.optIdx);
  };

  Host.prototype.verifyRoute = function (route) {
    if (!this._require("verifyFinalRoute")) return { ok: false, error: { code: "capability_unconfigured", safeMessage: "验证入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    try {
      // v3.6.1：内部校验失败时外层必须如实报告失败，不得仍报告成功
      var inner = this._ui.verifyFinalRoute(route);
      if (!inner || inner.ok !== true) {
        return {
          ok: false,
          error: {
            code: inner && inner.status === "empty" ? "invalid_input" : "infeasible",
            safeMessage: (inner && inner.reason) ? String(inner.reason) : "路线未通过校验",
            retryable: false,
            traceId: "host_" + Date.now()
          }
        };
      }
      return { ok: true, result: inner };
    } catch (e) {
      return { ok: false, error: { code: "infeasible", safeMessage: "路线验证失败", retryable: false, traceId: "host_" + Date.now() } };
    }
  };

  Host.prototype.undoLastStep = function () {
    if (!this._require("undoLastStep")) return { ok: false, error: { code: "capability_unconfigured", safeMessage: "撤销入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    this._ui.undoLastStep();
    return { ok: true };
  };

  Host.prototype.projectToMainMap = function () {
    if (!this._require("projectToMainMap")) return { ok: false, error: { code: "capability_unconfigured", safeMessage: "投屏入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    this._ui.projectToMainMap();
    return { ok: true };
  };

  Host.prototype.getFinalRouteSnapshot = function () {
    if (!this._require("finalRouteSnapshot")) return null;
    var snap = this._ui.getFinalRouteSnapshot();
    return snap ? JSON.parse(JSON.stringify(snap)) : null;
  };

  /* ---------------- v3.6.1 新增受控入口 ----------------
   * getTripContext：当前行程真实求解上下文（无正式路线也可读，路网面板使用）
   * setEdgeOverride / clearEdgeOverride：人工边修正（更新 matrixVersion 并重算路线）
   * adoptGuardianProposal：守护建议正式采纳（复验 + 写入正式路线 + 持久化）
   */
  Host.prototype.getTripContext = function () {
    if (!this._ui || typeof this._ui.getTripContextSnapshot !== "function") {
      return { ok: false, error: { code: "capability_unconfigured", safeMessage: "行程上下文入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    }
    return { ok: true, context: this._ui.getTripContextSnapshot() };
  };

  Host.prototype.setEdgeOverride = function (fromId, toId, minutes) {
    if (!this._ui || typeof this._ui.setEdgeOverride !== "function") {
      return { ok: false, error: { code: "capability_unconfigured", safeMessage: "路网修正入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    }
    return this._ui.setEdgeOverride(fromId, toId, minutes);
  };

  Host.prototype.clearEdgeOverride = function (fromId, toId) {
    if (!this._ui || typeof this._ui.clearEdgeOverride !== "function") {
      return { ok: false, error: { code: "capability_unconfigured", safeMessage: "路网修正入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    }
    return this._ui.clearEdgeOverride(fromId, toId);
  };

  Host.prototype.adoptGuardianProposal = function (proposal) {
    if (!this._ui || typeof this._ui.adoptGuardianProposal !== "function") {
      return { ok: false, error: { code: "capability_unconfigured", safeMessage: "建议采纳入口未接入", retryable: false, traceId: "host_" + Date.now() } };
    }
    return this._ui.adoptGuardianProposal(proposal);
  };

  /* ---------------- 卸载 ---------------- */
  Host.prototype.dispose = function () {
    this._disposed = true;
    this._stopPoll();
    this._subscribers = [];
    this._ui = null;
    this._engine = null;
  };

  return Host;
});
