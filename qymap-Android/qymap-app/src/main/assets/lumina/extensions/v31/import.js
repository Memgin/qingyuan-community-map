/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v31/import.js
 * 随手一发 · 多模态导入编排：
 *  - 识别行聚类、来源与行号保留、2–4 人限制
 *  - 会话级取消与过期回调丢弃
 *  - 明确同意后仅提交脱敏文字（原图与音频不上传）
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"), require("./redact.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v31import = factory(root.Lumina36.contracts, root.Lumina36.v31redact);
  }
})(typeof self !== "undefined" ? self : this, function (C, Redact) {
  "use strict";

  var MAX_MEMBERS = 4;
  var MIN_MEMBERS = 2;
  var MAX_LINES = 60;
  var MAX_LINE_CHARS = 2000;

  function createImportSession(options) {
    options = options || {};
    var now = options.now || function () { return new Date().toISOString(); };
    var rng = options.rng || Math.random;
    var cancelled = false;
    var status = "collecting";
    var lines = [];
    var speakerMap = {};
    var captureToken = null;

    function assertLive() {
      if (cancelled) throw new Error("import_session_cancelled");
    }
    function renumber() {
      lines.forEach(function (l, i) { l.lineNo = i + 1; });
    }
    function countSpeakers() {
      var set = {};
      lines.forEach(function (l) {
        var s = speakerMap[l.sourceLineId];
        if (s) set[s] = true;
      });
      return Object.keys(set).length;
    }
    function pushLine(text, source) {
      var id = C.newId("ln", rng);
      lines.push({ sourceLineId: id, source: source, lineNo: lines.length + 1, text: String(text).slice(0, MAX_LINE_CHARS) });
      speakerMap[id] = null;
      return id;
    }

    var api = {
      sessionId: C.newId("imp", rng),
      createdAt: now(),
      isCancelled: function () { return cancelled; },
      getStatus: function () { return status; },
      cancel: function () { cancelled = true; status = "cancelled"; return true; },

      addManualLine: function (text) {
        assertLive();
        if (lines.length >= MAX_LINES) return { ok: false, error: C.err("invalid_input", "行数超过上限 " + MAX_LINES, false) };
        if (typeof text !== "string" || !text.trim()) return { ok: false, error: C.err("invalid_input", "文本行为空", false) };
        return { ok: true, sourceLineId: pushLine(text, "manual") };
      },

      /* 识别结果行（OCR / 语音的 JS 侧接收）：只接收文本；禁止从文件名猜内容。
       * 捕获令牌不匹配的回调视为过期，静默丢弃。 */
      addRecognizedLine: function (text, source, token) {
        assertLive();
        if (source !== "ocr" && source !== "speech") {
          return { ok: false, error: C.err("invalid_input", "识别来源必须是 ocr/speech", false) };
        }
        if (captureToken && token !== captureToken) return { ok: false, stale: true };
        if (typeof text !== "string" || !text.trim()) return { ok: false, error: C.err("missing_data", "识别文本为空", false) };
        if (lines.length >= MAX_LINES) return { ok: false, error: C.err("invalid_input", "行数超过上限 " + MAX_LINES, false) };
        return { ok: true, sourceLineId: pushLine(text, source) };
      },

      setCaptureToken: function (t) {
        assertLive();
        captureToken = t ? String(t) : null;
        return true;
      },

      getLines: function () { return JSON.parse(JSON.stringify(lines)); },

      assignSpeaker: function (sourceLineId, memberId) {
        assertLive();
        if (!(sourceLineId in speakerMap)) return { ok: false, error: C.err("not_found", "找不到该行", false) };
        if (memberId == null) { speakerMap[sourceLineId] = null; return { ok: true }; }
        var mid = String(memberId).slice(0, 4);
        var known = Object.keys(speakerMap).some(function (k) { return speakerMap[k] === mid; });
        if (!known && countSpeakers() >= MAX_MEMBERS) {
          return { ok: false, error: C.err("invalid_input", "成员最多 " + MAX_MEMBERS + " 人，超出请手动整理", false) };
        }
        speakerMap[sourceLineId] = mid;
        return { ok: true };
      },

      removeLine: function (sourceLineId) {
        assertLive();
        var idx = -1;
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].sourceLineId === sourceLineId) { idx = i; break; }
        }
        if (idx < 0) return { ok: false, error: C.err("not_found", "找不到该行", false) };
        lines.splice(idx, 1);
        delete speakerMap[sourceLineId];
        renumber();
        return { ok: true };
      },

      updateLineText: function (sourceLineId, text) {
        assertLive();
        var line = lines.find(function (l) { return l.sourceLineId === sourceLineId; });
        if (!line) return { ok: false, error: C.err("not_found", "找不到该行", false) };
        if (typeof text !== "string" || !text.trim()) return { ok: false, error: C.err("invalid_input", "文本不能为空", false) };
        line.text = text.slice(0, MAX_LINE_CHARS);
        return { ok: true };
      },

      mergeLines: function (sourceLineIds, joinedText) {
        assertLive();
        if (!Array.isArray(sourceLineIds) || sourceLineIds.length < 2) {
          return { ok: false, error: C.err("invalid_input", "合并至少需要两行", false) };
        }
        var found = sourceLineIds.map(function (id) {
          return lines.find(function (l) { return l.sourceLineId === id; });
        });
        for (var i = 0; i < found.length; i++) {
          if (!found[i]) return { ok: false, error: C.err("not_found", "找不到第 " + (i + 1) + " 行", false) };
        }
        var sources = {};
        found.forEach(function (l) { sources[l.source] = true; });
        if (Object.keys(sources).length > 1) {
          return { ok: false, error: C.err("invalid_input", "不同来源的行不能自动合并，请手动整理文本", false) };
        }
        var speakers = sourceLineIds.map(function (id) { return speakerMap[id]; });
        var speaker = speakers.every(function (s) { return s === speakers[0]; }) ? speakers[0] : null;
        var text = typeof joinedText === "string" && joinedText.trim()
          ? joinedText
          : found.map(function (l) { return l.text; }).join(" ");
        for (var j = sourceLineIds.length - 1; j >= 0; j--) api.removeLine(sourceLineIds[j]);
        var mergedId = pushLine(text, found[0].source);
        speakerMap[mergedId] = speaker;
        renumber();
        return { ok: true, sourceLineId: mergedId, speaker: speaker };
      },

      /* 聚类视图：连续同发言人行合并；未指定发言人的组保留 null */
      cluster: function () {
        assertLive();
        var clusters = [];
        var current = null;
        lines.forEach(function (l) {
          var speaker = speakerMap[l.sourceLineId];
          if (current && current.speaker === speaker && speaker !== null) {
            current.lineIds.push(l.sourceLineId);
            current.texts.push(l.text);
          } else {
            current = { speaker: speaker, lineIds: [l.sourceLineId], texts: [l.text] };
            clusters.push(current);
          }
        });
        var memberCount = countSpeakers();
        return {
          clusters: clusters,
          unknownSpeakerClusters: clusters.filter(function (c) { return c.speaker === null; }).length,
          memberCount: memberCount,
          withinMemberLimit: memberCount >= MIN_MEMBERS && memberCount <= MAX_MEMBERS
        };
      },

      /* 提交预览：脱敏后纯文本，无原图 / 音频引用 */
      buildSubmitPreview: function (nameMap) {
        assertLive();
        var items = lines.map(function (l) {
          return { sourceLineId: l.sourceLineId, speaker: speakerMap[l.sourceLineId], text: l.text };
        });
        return Redact.buildPreview(items, nameMap || null);
      },

      /* 明确同意后生成待提交输入（consent.scope 必须为 interpret_text_only） */
      buildConfirmedInput: function (consent) {
        assertLive();
        if (cancelled) return { ok: false, error: C.err("invalid_input", "会话已取消", false) };
        if (!consent || consent.scope !== "interpret_text_only" || consent.confirmed !== true) {
          return { ok: false, error: C.err("permission_denied", "需用户明确同意后才能发送文字到云端", false) };
        }
        var cl = this.cluster();
        if (!cl.withinMemberLimit) {
          return { ok: false, error: C.err("invalid_input", "成员须为 2–4 人；当前 " + cl.memberCount + " 人，超出请手动整理", false) };
        }
        if (cl.unknownSpeakerClusters > 0) {
          return { ok: false, error: C.err("missing_data", "仍有 " + cl.unknownSpeakerClusters + " 组发言未指定成员", false) };
        }
        var preview = this.buildSubmitPreview(consent.nameMap || null);
        var byMember = {};
        var order = [];
        preview.items.forEach(function (p) {
          if (!byMember[p.speaker]) {
            byMember[p.speaker] = { texts: [], sourceLineIds: [] };
            order.push(p.speaker);
          }
          byMember[p.speaker].texts.push(p.text);
          byMember[p.speaker].sourceLineIds.push(p.sourceLineId);
        });
        return {
          ok: true,
          input: {
            consentScope: "interpret_text_only",
            members: order.map(function (sp) {
              return {
                memberId: sp,
                text: byMember[sp].texts.join(" "),
                sourceLineIds: byMember[sp].sourceLineIds,
                confirmed: true
              };
            }),
            redactionSummary: preview.redactionSummary
          },
          originalImageRef: null,
          originalAudioRef: null
        };
      },

      finish: function () {
        assertLive();
        status = "done";
        return true;
      }
    };
    return api;
  }

  return {
    createImportSession: createImportSession,
    MAX_MEMBERS: MAX_MEMBERS,
    MIN_MEMBERS: MIN_MEMBERS,
    MAX_LINES: MAX_LINES
  };
});
