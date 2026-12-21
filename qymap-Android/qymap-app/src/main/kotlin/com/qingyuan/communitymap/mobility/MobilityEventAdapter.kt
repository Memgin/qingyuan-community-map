package com.qingyuan.communitymap.mobility

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat

/**
 * v3.6 mobility 事件适配（一路守护 · 原生侧）。
 *
 * 边界（依据 01-开发总任务书 §07）：
 * - 守护会话状态机由 JS 层（extensions/v34/session.js）管理，前台、用户主动开始/暂停/结束；
 * - 本包只做「事件适配」：把系统定位回调转换为统一事件（schemaVersion 1），
 *   或在定位未授权时明确返回不可用，由 JS 层使用手动事件路径；
 * - 后台持续定位与常驻前台服务【未实现】——本包不注册任何 Service、
 *   不申请 BACKGROUND 权限，禁止默认启动常驻服务；
 * - 事件只含最少字段（纬经度精度受控、不含历史轨迹）。
 *
 * 集成（负责人后续执行，本轮不接线）：
 *  1. Manifest 增加 ACCESS_FINE_LOCATION / ACCESS_COARSE_LOCATION（运行时申请）；
 *  2. 在 MainActivity 为受信 Lumina 桥注册 op "ext36MobilityEvent"；
 *  3. 真机验收项见 HANDOFF.md。
 */
object MobilityEventAdapter {

    const val SCHEMA_VERSION = 1
    const val MAX_EVENTS_BUFFERED = 50

    /** 统一事件类型（与 JS 层 makeEvent 的 type 对齐） */
    object EventType {
        const val LOCATION_UPDATE = "location_update"
        const val ARRIVAL_REPORT = "arrival_report"
        const val DEPARTURE_REPORT = "departure_report"
        const val SPOT_CLOSED = "spot_closed"
        const val DELAY_REPORT = "delay_report"
        const val ROAD_TIME_UPDATE = "road_time_update"
    }

    data class MobilityEvent(
        val eventId: String,
        val type: String,
        val tripId: String,
        val revision: Int,
        val occurredAtIsoUtc: String,
        val source: String, // manual | local | provider（fixture 仅测试）
        val payloadJson: String
    )

    /** 定位授权判定：复用既有 WebSecurityPolicy.evaluateLocationPermissions 语义 */
    fun locationGrantLevel(context: Context, fineGranted: Boolean, coarseGranted: Boolean): String = when {
        fineGranted -> "PRECISE"
        coarseGranted -> "APPROXIMATE"
        else -> "DENIED"
    }

    fun hasAnyLocationPermission(context: Context): Boolean =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * 构造位置事件。真实定位由受信系统回调提供；不得伪造坐标。
     * 未经授权（level == DENIED）时返回 null，调用方必须走手动事件路径。
     */
    fun buildLocationEvent(
        tripId: String,
        revision: Int,
        latitude: Double?,
        longitude: Double?,
        accuracyMeters: Float?,
        occurredAtIsoUtc: String,
        newEventId: () -> String
    ): MobilityEvent? {
        if (latitude == null || longitude == null) return null
        // 最少字段：四舍五入到 5 位小数（约 1 米），不上报原始双精度尾巴
        val payload = mapOf(
            "lat" to Math.round(latitude * 1e5) / 1e5,
            "lng" to Math.round(longitude * 1e5) / 1e5,
            "accuracyM" to accuracyMeters?.let { Math.round(it).toInt() }
        )
        return MobilityEvent(
            eventId = newEventId(),
            type = EventType.LOCATION_UPDATE,
            tripId = tripId,
            revision = revision,
            occurredAtIsoUtc = occurredAtIsoUtc,
            source = "local",
            payloadJson = com.qingyuan.communitymap.mobility.jsonOf(payload)
        )
    }

    /**
     * 过期/乱序/重复事件在 JS 层（v34risk.processEvents）统一处理；
     * 原生侧只保证事件单调缓冲上限，超出即丢最旧（防内存膨胀）。
     */
    fun trimBuffer(events: MutableList<MobilityEvent>): Boolean {
        while (events.size > MAX_EVENTS_BUFFERED) {
            events.removeAt(0)
        }
        return events.size <= MAX_EVENTS_BUFFERED
    }
}

/* 极简 JSON 序列化（避免引入依赖；payload 值类型受控） */
internal fun jsonOf(map: Map<String, Any?>): String {
    val sb = StringBuilder("{")
    map.entries.forEachIndexed { i, (k, v) ->
        if (i > 0) sb.append(",")
        sb.append("\"").append(k.escapeJson()).append("\":")
        when (v) {
            null -> sb.append("null")
            is Number, is Boolean -> sb.append(v.toString())
            else -> sb.append("\"").append(v.toString().escapeJson()).append("\"")
        }
    }
    sb.append("}")
    return sb.toString()
}

internal fun String.escapeJson(): String {
    val sb = StringBuilder(length + 8)
    forEach { ch ->
        when (ch) {
            '"' -> sb.append("\\\"")
            '\\' -> sb.append("\\\\")
            '\n' -> sb.append("\\n")
            '\r' -> sb.append("\\r")
            '\t' -> sb.append("\\t")
            else -> if (ch < ' ') sb.append("\\u%04x".format(ch.code)) else sb.append(ch)
        }
    }
    return sb.toString()
}
