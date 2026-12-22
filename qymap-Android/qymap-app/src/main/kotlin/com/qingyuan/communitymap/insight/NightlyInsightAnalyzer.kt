package com.qingyuan.communitymap.insight

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * 本地偏好记忆与地理/运动健康分析引擎（纯 Kotlin，可离线单测）。
 * 所有分析仅在设备本地完成，不上传原始定位轨迹与运动健康数据。
 */
object NightlyInsightAnalyzer {

    const val DEFAULT_SCHEDULE_HOUR = 23
    const val DEFAULT_SCHEDULE_MINUTE = 0
    const val MAX_LOCATION_SAMPLES = 96

    data class LocationSample(
        val lat: Double,
        val lng: Double,
        val timestampMs: Long,
        val accuracyM: Float = 0f,
        val source: String = "passive"
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("lat", lat)
            put("lng", lng)
            put("ts", timestampMs)
            put("acc", accuracyM.toDouble())
            put("src", source)
        }

        companion object {
            fun fromJson(obj: JSONObject?): LocationSample? {
                if (obj == null) return null
                val lat = obj.optDouble("lat", Double.NaN)
                val lng = obj.optDouble("lng", Double.NaN)
                val ts = obj.optLong("ts", 0L)
                if (lat.isNaN() || lng.isNaN() || lat < -90.0 || lat > 90.0 || lng < -180.0 || lng > 180.0) {
                    return null
                }
                return LocationSample(
                    lat = lat,
                    lng = lng,
                    timestampMs = ts,
                    accuracyM = obj.optDouble("acc", 0.0).toFloat(),
                    source = obj.optString("src", "passive")
                )
            }
        }
    }

    data class InferredPreference(
        val tag: String,
        val field: String,
        val reason: String,
        val confidence: String,
        val category: String // "health" | "geo"
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("tag", tag)
            put("field", field)
            put("reason", reason)
            put("confidence", confidence)
            put("category", category)
        }

        companion object {
            fun fromJson(obj: JSONObject?): InferredPreference? {
                if (obj == null) return null
                val tag = obj.optString("tag", "").trim()
                if (tag.isEmpty()) return null
                return InferredPreference(
                    tag = tag,
                    field = obj.optString("field", "preferTag"),
                    reason = obj.optString("reason", ""),
                    confidence = obj.optString("confidence", "medium"),
                    category = obj.optString("category", "geo")
                )
            }
        }
    }

    data class NightlyAnalysisReport(
        val analyzedAtMs: Long,
        val nextRunAtMs: Long,
        val scheduleText: String,
        val dailySteps: Int,
        val stepSource: String,
        val walkingStyle: String,
        val locationSampleCount: Int,
        val activityRadiusKm: Double,
        val topAreaName: String,
        val activePeriod: String,
        val suggestions: List<InferredPreference>,
        val summary: String
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("analyzedAtMs", analyzedAtMs)
            put("nextRunAtMs", nextRunAtMs)
            put("scheduleText", scheduleText)
            put("dailySteps", dailySteps)
            put("stepSource", stepSource)
            put("walkingStyle", walkingStyle)
            put("locationSampleCount", locationSampleCount)
            put("activityRadiusKm", activityRadiusKm)
            put("topAreaName", topAreaName)
            put("activePeriod", activePeriod)
            put("summary", summary)
            val arr = JSONArray()
            suggestions.forEach { arr.put(it.toJson()) }
            put("suggestions", arr)
        }

        companion object {
            fun fromJson(obj: JSONObject?): NightlyAnalysisReport? {
                if (obj == null) return null
                val analyzedAt = obj.optLong("analyzedAtMs", 0L)
                if (analyzedAt <= 0L) return null
                val arr = obj.optJSONArray("suggestions")
                val list = mutableListOf<InferredPreference>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        InferredPreference.fromJson(arr.optJSONObject(i))?.let { list.add(it) }
                    }
                }
                return NightlyAnalysisReport(
                    analyzedAtMs = analyzedAt,
                    nextRunAtMs = obj.optLong("nextRunAtMs", 0L),
                    scheduleText = obj.optString("scheduleText", "每晚 23:00"),
                    dailySteps = obj.optInt("dailySteps", 0),
                    stepSource = obj.optString("stepSource", "none"),
                    walkingStyle = obj.optString("walkingStyle", "待采集"),
                    locationSampleCount = obj.optInt("locationSampleCount", 0),
                    activityRadiusKm = obj.optDouble("activityRadiusKm", 0.0),
                    topAreaName = obj.optString("topAreaName", "暂无位置样本"),
                    activePeriod = obj.optString("activePeriod", "待分析"),
                    suggestions = list,
                    summary = obj.optString("summary", "")
                )
            }
        }
    }

    private data class RegionAnchor(
        val name: String,
        val tag: String,
        val lat: Double,
        val lng: Double,
        val radiusKm: Double
    )

    // 清远本地典型生活与出行片区参考锚点（用于本地聚合分析，不联网上传坐标）
    private val QINGYUAN_ANCHORS = listOf(
        RegionAnchor("北江沿岸", "江景", 23.6860, 113.0590, 3.2),
        RegionAnchor("飞来湖片区", "公园", 23.7020, 113.0280, 3.0),
        RegionAnchor("笔架山周边", "爬山", 23.7360, 113.0420, 4.5),
        RegionAnchor("顺盈与新城商圈", "咖啡", 23.6818, 113.0560, 2.8),
        RegionAnchor("老城风味街区", "美食", 23.6940, 113.0520, 2.5),
        RegionAnchor("清城人文街区", "人文", 23.7010, 113.0630, 3.0)
    )

    /**
     * 计算下一次定时分析时间戳（默认每天 23:00）。
     * 若当前时间尚未到达今日 23:00，返回今日 23:00；若已到达或超过，返回次日 23:00。
     */
    @JvmStatic
    fun computeNextRunMillis(
        nowMs: Long,
        timeZone: TimeZone = TimeZone.getDefault(),
        hourOfDay: Int = DEFAULT_SCHEDULE_HOUR,
        minute: Int = DEFAULT_SCHEDULE_MINUTE
    ): Long {
        val cal = Calendar.getInstance(timeZone).apply {
            timeInMillis = nowMs
            set(Calendar.HOUR_OF_DAY, hourOfDay.coerceIn(0, 23))
            set(Calendar.MINUTE, minute.coerceIn(0, 59))
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        if (cal.timeInMillis <= nowMs) {
            cal.add(Calendar.DAY_OF_YEAR, 1)
        }
        return cal.timeInMillis
    }

    @JvmStatic
    fun haversineKm(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val r = 6371.0
        val dLat = Math.toRadians(lat2 - lat1)
        val dLng = Math.toRadians(lng2 - lng1)
        val a = sin(dLat / 2.0).pow(2.0) +
            cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLng / 2.0).pow(2.0)
        return 2.0 * r * asin(sqrt(a.coerceIn(0.0, 1.0)))
    }

    /**
     * 综合本地运动健康（步数）与后台定位样本生成偏好建议报告。
     * 无真实数据时如实标记为待采集，绝不伪造步数或足迹。
     */
    @JvmStatic
    fun analyze(
        nowMs: Long,
        dailySteps: Int,
        stepSource: String,
        samples: List<LocationSample>,
        timeZone: TimeZone = TimeZone.getDefault(),
        scheduleHour: Int = DEFAULT_SCHEDULE_HOUR,
        scheduleMinute: Int = DEFAULT_SCHEDULE_MINUTE
    ): NightlyAnalysisReport {
        val nextRunAt = computeNextRunMillis(nowMs, timeZone, scheduleHour, scheduleMinute)
        val scheduleText = String.format(Locale.US, "每晚 %02d:%02d", scheduleHour, scheduleMinute)
        val suggestions = mutableListOf<InferredPreference>()

        // 1. 运动健康步数分析
        val safeSteps = dailySteps.coerceAtLeast(0)
        val walkingStyle: String
        when {
            safeSteps <= 0 -> {
                walkingStyle = "待采集"
            }
            safeSteps < 3500 -> {
                walkingStyle = "轻松漫步"
                suggestions.add(
                    InferredPreference(
                        tag = "少走路",
                        field = "preferTag",
                        reason = "今日步数约 $safeSteps 步，偏好轻松少走、点位紧凑的路线",
                        confidence = "high",
                        category = "health"
                    )
                )
            }
            safeSteps < 9000 -> {
                walkingStyle = "适中步行"
                suggestions.add(
                    InferredPreference(
                        tag = "公园",
                        field = "preferTag",
                        reason = "今日步数约 $safeSteps 步，适合公园与滨江休闲漫步",
                        confidence = "medium",
                        category = "health"
                    )
                )
            }
            else -> {
                walkingStyle = "热爱徒步"
                suggestions.add(
                    InferredPreference(
                        tag = "爬山",
                        field = "preferTag",
                        reason = "今日步数达 $safeSteps 步，活动量充沛，适合步道或登山行程",
                        confidence = "high",
                        category = "health"
                    )
                )
            }
        }

        // 2. 后台定位地理信息聚类与活动半径分析
        val validSamples = samples.filter {
            !it.lat.isNaN() && !it.lng.isNaN() && it.lat in -90.0..90.0 && it.lng in -180.0..180.0
        }

        var activityRadiusKm = 0.0
        var topAreaName = "暂无位置样本"
        var activePeriod = "待分析"

        if (validSamples.isNotEmpty()) {
            val avgLat = validSamples.map { it.lat }.average()
            val avgLng = validSamples.map { it.lng }.average()
            val maxDist = validSamples.maxOf { haversineKm(avgLat, avgLng, it.lat, it.lng) }
            activityRadiusKm = (maxDist * 10.0).roundToInt() / 10.0

            // 匹配清远本地片区
            val hitCounts = linkedMapOf<RegionAnchor, Int>()
            for (sample in validSamples) {
                var bestAnchor: RegionAnchor? = null
                var bestDist = Double.MAX_VALUE
                for (anchor in QINGYUAN_ANCHORS) {
                    val d = haversineKm(sample.lat, sample.lng, anchor.lat, anchor.lng)
                    if (d <= anchor.radiusKm && d < bestDist) {
                        bestDist = d
                        bestAnchor = anchor
                    }
                }
                if (bestAnchor != null) {
                    hitCounts[bestAnchor] = (hitCounts[bestAnchor] ?: 0) + 1
                }
            }

            val topEntry = hitCounts.entries.maxByOrNull { it.value }
            if (topEntry != null) {
                val anchor = topEntry.key
                topAreaName = anchor.name
                val alreadyHas = suggestions.any { it.tag == anchor.tag }
                if (!alreadyHas) {
                    suggestions.add(
                        InferredPreference(
                            tag = anchor.tag,
                            field = "preferTag",
                            reason = "近期定位常出现在${anchor.name}（命中 ${topEntry.value} 次）",
                            confidence = if (topEntry.value >= 3) "high" else "medium",
                            category = "geo"
                        )
                    )
                }
            } else {
                topAreaName = "清远周边（半径 ${activityRadiusKm} km）"
            }

            // 活跃出行时段统计
            var morning = 0
            var afternoon = 0
            var evening = 0
            val cal = Calendar.getInstance(timeZone)
            for (sample in validSamples) {
                if (sample.timestampMs <= 0L) continue
                cal.timeInMillis = sample.timestampMs
                when (cal.get(Calendar.HOUR_OF_DAY)) {
                    in 6..11 -> morning++
                    in 12..17 -> afternoon++
                    in 18..23 -> evening++
                }
            }
            activePeriod = when {
                afternoon >= morning && afternoon >= evening && afternoon > 0 -> "午后出行较多"
                evening >= morning && evening > 0 -> "傍晚与夜间活跃"
                morning > 0 -> "上午出行较多"
                else -> "待积累更多时段样本"
            }
        }

        val summary = buildString {
            if (safeSteps > 0) {
                append("运动：今日约 ").append(safeSteps).append(" 步（").append(walkingStyle).append("）")
            } else {
                append("运动：暂无步数样本")
            }
            append("；")
            if (validSamples.isNotEmpty()) {
                append("地理：采集 ").append(validSamples.size).append(" 个位置点，常驻 ").append(topAreaName)
            } else {
                append("地理：暂无定位样本")
            }
        }

        return NightlyAnalysisReport(
            analyzedAtMs = nowMs,
            nextRunAtMs = nextRunAt,
            scheduleText = scheduleText,
            dailySteps = safeSteps,
            stepSource = stepSource,
            walkingStyle = walkingStyle,
            locationSampleCount = validSamples.size,
            activityRadiusKm = activityRadiusKm,
            topAreaName = topAreaName,
            activePeriod = activePeriod,
            suggestions = suggestions,
            summary = summary
        )
    }
}
