package com.qingyuan.communitymap.capture

import android.net.Uri

/**
 * v3.6 capture 媒体选取参数契约（随手一发 · 单张图片）。
 *
 * 设计约束（依据 01-开发总任务书 §04 与本工程依赖白名单 DEPENDENCIES.md）：
 * - 本工程刻意保持依赖极简（仅 androidx.webkit，宿主为 android.app.Activity），
 *   因此选图走宿主 MainActivity 的 ACTION_OPEN_DOCUMENT + onActivityResult 流程，
 *   不引入 androidx.activity / appcompat；
 * - 本文件只承载与 JS 侧 capture.js 对齐的常量契约与纯图元校验，不含 UI 逻辑；
 * - 选择结果只在本机会话内使用，原图路径与字节不会进入网页层或任何持久层。
 */
object MediaPickerContract {

    /** 类型白名单：与 JS 侧 capture.js ALLOWED_IMAGE_TYPES 保持一致 */
    val allowedTypes = setOf("image/jpeg", "image/png", "image/webp", "image/heic")

    /** 大小上限：与 JS 侧 MAX_IMAGE_BYTES 保持一致（12MB） */
    const val MAX_BYTES: Long = 12L * 1024 * 1024

    /** 降采样到适合 OCR 的最大边长（大图先缩再识别，控制内存） */
    const val OCR_MAX_DIMENSION = 2048

    /** URI 元数据静态校验（原生侧二次防线；读不到如实返回 -1） */
    fun probeSize(resolver: android.content.ContentResolver, uri: Uri): Long {
        return try {
            resolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                val len = afd.length
                if (len == android.content.res.AssetFileDescriptor.UNKNOWN_LENGTH) -1L else len
            } ?: -1L
        } catch (_: SecurityException) {
            -1L
        } catch (_: java.io.FileNotFoundException) {
            -1L
        }
    }
}

/** 降采样工具：解码边界 + inSampleSize，不缓存原始大图。 */
object ImageDownsampler {
    fun sampleSizeFor(boundsWidth: Int, boundsHeight: Int, maxDimension: Int): Int {
        if (boundsWidth <= 0 || boundsHeight <= 0) return 1
        var sample = 1
        var w = boundsWidth
        var h = boundsHeight
        while (w / 2 >= maxDimension / 2 && h / 2 >= maxDimension / 2) {
            w /= 2
            h /= 2
            sample *= 2
        }
        return sample
    }
}
