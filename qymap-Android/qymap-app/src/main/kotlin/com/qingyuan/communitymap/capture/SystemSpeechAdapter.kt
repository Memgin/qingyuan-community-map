package com.qingyuan.communitymap.capture

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * v3.6 capture 语音适配器（随手一发 · 语音）。
 *
 * 边界（依据 01-开发总任务书 §04）：
 * - 只在用户明确操作后启动（ext36StartSpeech 桥调用即视为用户操作）；
 * - 处理拒权（RECORD_AUDIO）、识别服务缺失（isRecognitionAvailable=false）、取消与超时；
 * - 界面必须说明系统语音服务可能联网，并始终保留文字输入路径；
 * - 音频不落盘、不上传本应用服务器；识别文本作为 ocr/speech 来源行进入审核。
 */
interface SpeechRecognitionAdapter {
    fun isAvailable(): Boolean
    fun hasRecordPermission(): Boolean

    /** Java 友好回调接口（宿主 MainActivity 为 Java） */
    interface PartialCallback { fun onPartial(text: String) }
    interface FinalCallback { fun onFinal(text: String) }
    interface ErrorCallback { fun onError(code: String) }

    /**
     * 开始一次听写。result 只回传文本（逐段），error 回传安全码：
     * permission_denied / service_missing / cancelled / timeout / no_speech。
     */
    fun startOnce(
        requestId: String,
        timeoutMs: Long,
        onPartial: PartialCallback,
        onFinal: FinalCallback,
        onError: ErrorCallback
    ): Boolean

    fun cancel(requestId: String)
}

/** 能力未接入 / 系统无识别服务时的默认实现。 */
class UnavailableSpeechAdapter(private val context: Context) : SpeechRecognitionAdapter {
    override fun isAvailable(): Boolean = false
    override fun hasRecordPermission(): Boolean =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    override fun startOnce(
        requestId: String,
        timeoutMs: Long,
        onPartial: SpeechRecognitionAdapter.PartialCallback,
        onFinal: SpeechRecognitionAdapter.FinalCallback,
        onError: SpeechRecognitionAdapter.ErrorCallback
    ): Boolean {
        onError.onError("capability_unconfigured")
        return false
    }

    override fun cancel(requestId: String) { /* 无任务 */ }
}

/**
 * 基于 SpeechRecognizer 的实现（需要设备支持；接入时由集成人注册并接线）。
 * 超时用主线程 Handler 实现；requestId 不匹配的回调一律丢弃（过期回调防护）。
 */
class SystemSpeechAdapter(
    private val context: Context,
    private val mainThread: android.os.Handler
) : SpeechRecognitionAdapter {

    private var activeRequestId: String? = null
    private var recognizer: SpeechRecognizer? = null
    private var timeoutRunnable: Runnable? = null
    private var finalEmitted = false

    override fun isAvailable(): Boolean = SpeechRecognizer.isRecognitionAvailable(context)

    override fun hasRecordPermission(): Boolean =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    override fun startOnce(
        requestId: String,
        timeoutMs: Long,
        onPartial: SpeechRecognitionAdapter.PartialCallback,
        onFinal: SpeechRecognitionAdapter.FinalCallback,
        onError: SpeechRecognitionAdapter.ErrorCallback
    ): Boolean {
        if (!hasRecordPermission()) {
            onError.onError("permission_denied")
            return false
        }
        if (!isAvailable()) {
            onError.onError("service_missing")
            return false
        }
        activeRequestId = requestId
        finalEmitted = false
        val rec = SpeechRecognizer.createSpeechRecognizer(context)
        recognizer = rec
        val intent = android.content.Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN")
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        }
        rec.setRecognitionListener(object : RecognitionListener {
            private fun live(id: String) = id == activeRequestId && !finalEmitted

            override fun onReadyForSpeech(params: Bundle?) { }
            override fun onBeginningOfSpeech() { }
            override fun onRmsChanged(rmsdB: Float) { }
            override fun onBufferReceived(buffer: ByteArray?) { }
            override fun onEndOfSpeech() { }

            override fun onPartialResults(partialResults: Bundle?) {
                val text = firstText(partialResults)
                if (live(requestId) && !text.isNullOrEmpty()) onPartial.onPartial(text)
            }

            override fun onResults(results: Bundle?) {
                if (!live(requestId)) return
                finalEmitted = true
                clearTimeout()
                val text = firstText(results)
                if (text.isNullOrEmpty()) onError.onError("no_speech") else onFinal.onFinal(text)
                release()
            }

            override fun onError(error: Int) {
                if (!live(requestId)) return
                finalEmitted = true
                clearTimeout()
                onError.onError(mapError(error))
                release()
            }

            override fun onEvent(eventType: Int, params: Bundle?) { }
        })
        rec.startListening(intent)
        scheduleTimeout(requestId, timeoutMs) {
            finalEmitted = true
            onError.onError("timeout")
            release()
        }
        return true
    }

    override fun cancel(requestId: String) {
        if (requestId != activeRequestId) return
        activeRequestId = null
        release()
    }

    private fun scheduleTimeout(requestId: String, timeoutMs: Long, onTimeout: () -> Unit) {
        val r = Runnable { if (activeRequestId == requestId && !finalEmitted) onTimeout() }
        timeoutRunnable = r
        mainThread.postDelayed(r, timeoutMs)
    }

    private fun clearTimeout() {
        timeoutRunnable?.let { mainThread.removeCallbacks(it) }
        timeoutRunnable = null
    }

    private fun release() {
        try { recognizer?.destroy() } catch (_: Exception) { }
        recognizer = null
        activeRequestId = null
    }

    private fun firstText(bundle: Bundle?): String? {
        val list = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return null
        return list.firstOrNull()
    }

    private fun mapError(code: Int): String = when (code) {
        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no_speech"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission_denied"
        SpeechRecognizer.ERROR_CLIENT -> "service_missing"
        else -> "service_missing"
    }
}
