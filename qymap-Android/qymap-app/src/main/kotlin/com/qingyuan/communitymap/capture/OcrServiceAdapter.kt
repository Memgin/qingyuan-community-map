package com.qingyuan.communitymap.capture

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import java.io.ByteArrayInputStream
import java.util.concurrent.ConcurrentHashMap

/**
 * v3.6.1-rc2 capture 文字识别适配器（随手一发 · 本地中文 OCR）。
 *
 * 隐私与安全边界：
 * - 使用 Google ML Kit 端侧中文识别器（text-recognition-chinese），图片仅在设备本地内存解码、
 *   降采样与方向修正，绝不上传原图字节或路径至任何服务端或网页持久层；
 * - 支持 requestId 取消与过期丢弃；完成后立即 recycle Bitmap；
 * - 若设备运行环境异常导致 ML Kit 不可用，自动降级为 UnavailableOcrAdapter，提示手动输入。
 */
interface OcrServiceAdapter {
    /** 是否可用（端侧中文 OCR 已就绪） */
    fun isAvailable(): Boolean

    /** 行级回调（Java 友好接口，宿主为 Java） */
    interface LineCallback {
        fun onLine(lineIndex: Int, text: String)
    }

    /** 识别完成回调（按从上到下顺序返回全部非空文本行） */
    interface CompleteCallback {
        fun onComplete(lines: List<String>)
    }

    /** 错误回调：只传安全错误码，不携带原始图片或路径 */
    interface ErrorCallback {
        fun onError(code: String)
    }

    fun recognizeLines(
        bitmap: Bitmap,
        requestId: String,
        onLine: LineCallback,
        onError: ErrorCallback
    ): String

    fun recognizeLinesWithComplete(
        bitmap: Bitmap,
        requestId: String,
        onLine: LineCallback,
        onComplete: CompleteCallback,
        onError: ErrorCallback
    ): String {
        return recognizeLines(bitmap, requestId, onLine, onError)
    }

    fun cancel(requestId: String)

    fun close() { /* 默认无资源需释放 */ }
}

/** 能力未接入或初始化失败时的安全降级实现：绝不伪造识别结果。 */
class UnavailableOcrAdapter : OcrServiceAdapter {
    override fun isAvailable(): Boolean = false

    override fun recognizeLines(
        bitmap: Bitmap,
        requestId: String,
        onLine: OcrServiceAdapter.LineCallback,
        onError: OcrServiceAdapter.ErrorCallback
    ): String {
        if (!bitmap.isRecycled) bitmap.recycle()
        onError.onError("capability_unconfigured")
        return requestId
    }

    override fun cancel(requestId: String) { /* 无后台任务 */ }
}

/** 真实端侧中文 OCR 适配器（ML Kit Chinese Text Recognition，100% 本机推理，不上传原图）。 */
class MlKitChineseOcrAdapter : OcrServiceAdapter {
    private val recognizer: TextRecognizer =
        TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
    private val cancelledIds = ConcurrentHashMap.newKeySet<String>()
    @Volatile
    private var closed = false

    override fun isAvailable(): Boolean = !closed

    override fun recognizeLines(
        bitmap: Bitmap,
        requestId: String,
        onLine: OcrServiceAdapter.LineCallback,
        onError: OcrServiceAdapter.ErrorCallback
    ): String {
        return recognizeLinesWithComplete(
            bitmap,
            requestId,
            onLine,
            object : OcrServiceAdapter.CompleteCallback {
                override fun onComplete(lines: List<String>) {}
            },
            onError
        )
    }

    override fun recognizeLinesWithComplete(
        bitmap: Bitmap,
        requestId: String,
        onLine: OcrServiceAdapter.LineCallback,
        onComplete: OcrServiceAdapter.CompleteCallback,
        onError: OcrServiceAdapter.ErrorCallback
    ): String {
        if (closed) {
            if (!bitmap.isRecycled) bitmap.recycle()
            onError.onError("capability_unconfigured")
            return requestId
        }
        cancelledIds.remove(requestId)
        val image = try {
            InputImage.fromBitmap(bitmap, 0)
        } catch (_: Exception) {
            if (!bitmap.isRecycled) bitmap.recycle()
            onError.onError("decode_failed")
            return requestId
        }

        recognizer.process(image)
            .addOnSuccessListener { visionText ->
                if (closed || cancelledIds.remove(requestId)) return@addOnSuccessListener
                val orderedLines = visionText.textBlocks
                    .flatMap { it.lines }
                    .sortedWith(compareBy<com.google.mlkit.vision.text.Text.Line>(
                        { it.boundingBox?.top ?: Int.MAX_VALUE },
                        { it.boundingBox?.left ?: Int.MAX_VALUE }
                    ))
                    .mapNotNull { line ->
                        val t = line.text.trim()
                        if (t.isEmpty()) null else t
                    }
                if (orderedLines.isEmpty()) {
                    onError.onError("no_text")
                } else {
                    orderedLines.forEachIndexed { idx, txt ->
                        if (!cancelledIds.contains(requestId)) {
                            onLine.onLine(idx, txt)
                        }
                    }
                    if (!cancelledIds.contains(requestId)) {
                        onComplete.onComplete(orderedLines)
                    }
                }
            }
            .addOnFailureListener {
                if (closed || cancelledIds.remove(requestId)) return@addOnFailureListener
                onError.onError("ocr_failed")
            }
            .addOnCompleteListener {
                if (!bitmap.isRecycled) bitmap.recycle()
            }
        return requestId
    }

    override fun cancel(requestId: String) {
        if (requestId.isNotEmpty()) cancelledIds.add(requestId)
    }

    override fun close() {
        closed = true
        try {
            recognizer.close()
        } catch (_: Exception) { }
    }
}

/** OCR 输入预处理：降采样 + EXIF 方向修正 + 基本校验，失败返回 null（调用方降级手动文本）。 */
object OcrInputPreparer {
    @JvmStatic
    fun prepare(bytes: ByteArray, maxDimension: Int): Bitmap? {
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val opts = BitmapFactory.Options().apply {
            inSampleSize = ImageDownsampler.sampleSizeFor(bounds.outWidth, bounds.outHeight, maxDimension)
        }
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return applyExifOrientation(bytes, decoded)
    }

    private fun applyExifOrientation(bytes: ByteArray, src: Bitmap): Bitmap {
        val orientation = try {
            ExifInterface(ByteArrayInputStream(bytes))
                .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        } catch (_: Exception) {
            ExifInterface.ORIENTATION_NORMAL
        }
        val matrix = Matrix()
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                matrix.postRotate(90f); matrix.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                matrix.postRotate(270f); matrix.postScale(-1f, 1f)
            }
            else -> return src
        }
        return try {
            val rotated = Bitmap.createBitmap(src, 0, 0, src.width, src.height, matrix, true)
            if (rotated != src && !src.isRecycled) src.recycle()
            rotated
        } catch (_: OutOfMemoryError) {
            src
        }
    }
}
