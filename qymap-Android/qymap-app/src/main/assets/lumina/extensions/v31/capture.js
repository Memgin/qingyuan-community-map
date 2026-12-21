/* =====================================================================
 * Lumina 同行 v3.6 —— extensions/v31/capture.js
 * 媒体捕获 JS 侧适配边界：
 *  - 能力探测：window.QYLumina36Native（原生受信通道注入）或宿主桥
 *  - OCR / 语音能力缺失时返回 capability_unconfigured，提供手动文本回退
 *  - 图片仅经系统选择器选取单张（不扫描相册），本地降采样后交 OCR；
 *    语音仅用户操作后启动。原图 / 音频引用不进入任何持久层。
 * ===================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("../shared/contracts.js"));
  } else {
    root = root || (typeof self !== "undefined" ? self : globalThis);
    root.Lumina36 = root.Lumina36 || {};
    root.Lumina36.v31capture = factory(root.Lumina36.contracts);
  }
})(typeof self !== "undefined" ? self : this, function (C) {
  "use strict";

  var MAX_IMAGE_BYTES = 12 * 1024 * 1024;
  var ALLOWED_IMAGE_TYPES = { "image/jpeg": true, "image/png": true, "image/webp": true, "image/heic": true };
  var MAX_SPEECH_MS = 60 * 1000;

  function getNativeBridge() {
    if (typeof window === "undefined") return null;
    return window.QYLumina36Native && typeof window.QYLumina36Native === "object" ? window.QYLumina36Native : null;
  }

  function getCapabilities() {
    var native = getNativeBridge();
    return {
      imagePick: Boolean(native && typeof native.pickImage === "function"),
      ocr: Boolean(native && typeof native.recognizeText === "function"),
      speech: Boolean(native && typeof native.startSpeech === "function"),
      manualText: true // 始终可用的回退路径
    };
  }

  /* ---------------- 能力不可用的统一降级 ---------------- */
  function unavailableError(capability) {
    return C.err(
      "capability_unconfigured",
      capability + " 能力未接入：请改用手动粘贴文字（识别文本可手动输入后继续真实求解流程）",
      false
    );
  }

  function createCapture(options) {
    options = options || {};
    var rng = options.rng || Math.random;
    var requestSeq = 0;
    var disposed = false;

    function nextToken() {
      requestSeq += 1;
      return "cap_" + requestSeq + "_" + Math.floor(rng() * 0xffff);
    }

    return {
      getCapabilities: getCapabilities,

      /* ---------------- 选图（单张；仅经系统选择器） ---------------- */
      pickImage: function () {
        if (disposed) return { ok: false, error: C.err("invalid_input", "capture 已释放", false) };
        var native = getNativeBridge();
        if (!native || typeof native.pickImage !== "function") {
          return { ok: false, error: unavailableError("图片选择"), fallback: "manual_text" };
        }
        var token = nextToken();
        try {
          native.pickImage(token);
          return { ok: true, token: token };
        } catch (e) {
          return { ok: false, error: C.err("capability_unconfigured", "系统选择器调用失败：" + "请使用手动输入", false) };
        }
      },

      /* 原生回调入口（原生侧完成类型 / 大小校验后仅回传文本或错误码） */
      onImagePicked: function (token, meta) {
        if (disposed || token !== "cap_" + requestSeq + "_placeholder") { /* 占位：真实回调经 onCaptureResult */ }
        return { ok: false, stale: true };
      },

      /* ---------------- OCR ---------------- */
      recognizeText: function (token) {
        if (disposed) return { ok: false, error: C.err("invalid_input", "capture 已释放", false) };
        var native = getNativeBridge();
        if (!native || typeof native.recognizeText !== "function") {
          return { ok: false, error: unavailableError("本地文字识别"), fallback: "manual_text" };
        }
        try {
          native.recognizeText(token);
          return { ok: true, token: token };
        } catch (e) {
          return { ok: false, error: unavailableError("本地文字识别"), fallback: "manual_text" };
        }
      },

      /* ---------------- 语音（仅用户操作后启动；系统服务可能联网） ---------------- */
      startSpeech: function () {
        if (disposed) return { ok: false, error: C.err("invalid_input", "capture 已释放", false) };
        var native = getNativeBridge();
        if (!native || typeof native.startSpeech !== "function") {
          return { ok: false, error: unavailableError("语音识别"), fallback: "manual_text" };
        }
        var token = nextToken();
        try {
          native.startSpeech(token, MAX_SPEECH_MS);
          return { ok: true, token: token, notice: "系统语音服务可能联网处理音频；也可随时改用文字输入" };
        } catch (e) {
          return { ok: false, error: C.err("permission_denied", "语音识别被拒绝或不可用，请使用文字输入", false) };
        }
      },

      cancelSpeech: function () {
        var native = getNativeBridge();
        if (native && typeof native.cancelSpeech === "function") {
          try { native.cancelSpeech(); return { ok: true }; } catch (e) { return { ok: false, stale: true }; }
        }
        return { ok: true };
      },

      /* ---------------- 原生结果统一回调（requestId 一次回调） ---------------- */
      onCaptureResult: function (payload) {
        if (disposed) return { consumed: false, stale: true };
        if (!payload || typeof payload !== "object") return { consumed: false, stale: true };
        // 仅接受一次消费：由调用方把 token 与当前请求比对
        return { consumed: true, payload: payload };
      },

      dispose: function () {
        disposed = true;
        this.cancelSpeech();
      }
    };
  }

  /* 图片元数据静态校验（原生回调转 JSON 后的二次防线） */
  function validateImageMeta(meta) {
    if (!meta || typeof meta !== "object") return { ok: false, reason: "meta 缺失" };
    if (meta.byteSize != null && (typeof meta.byteSize !== "number" || meta.byteSize > MAX_IMAGE_BYTES)) {
      return { ok: false, reason: "图片超过大小上限" };
    }
    if (meta.mimeType != null && !ALLOWED_IMAGE_TYPES[meta.mimeType]) {
      return { ok: false, reason: "图片类型不受支持" };
    }
    return { ok: true };
  }

  return {
    createCapture: createCapture,
    validateImageMeta: validateImageMeta,
    getCapabilities: getCapabilities,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_SPEECH_MS: MAX_SPEECH_MS
  };
});
