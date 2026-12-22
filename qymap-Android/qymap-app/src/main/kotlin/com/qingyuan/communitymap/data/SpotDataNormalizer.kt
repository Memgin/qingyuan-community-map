package com.qingyuan.communitymap.data

import org.json.JSONArray
import org.json.JSONObject

/**
 * 地点契约解析、坐标合法性核验、分页合并去重与标签兼容工具
 * 对齐 Web 后端 functions/_lib/api.js 与前端 app.js 规则。
 */
object SpotDataNormalizer {

    const val DEFAULT_CENTER_LNG = 113.056
    const val DEFAULT_CENTER_LAT = 23.6818
    const val DEFAULT_ZOOM = 12

    const val QINGYUAN_MIN_LAT = 23.4
    const val QINGYUAN_MAX_LAT = 24.8
    const val QINGYUAN_MIN_LNG = 112.4
    const val QINGYUAN_MAX_LNG = 113.8

    data class SpotSummary(
        val id: String,
        val name: String,
        val category: String,
        val lat: Double?,
        val lng: Double?,
        val locationVerified: Boolean,
        val tags: List<String>,
        val imageUrl: String?
    )

    /**
     * 判断经纬度是否为全球合法有限坐标（不颠倒经纬度：lat ∈ [-90, 90], lng ∈ [-180, 180]）。
     */
    @JvmStatic
    fun isValidCoordinate(lat: Double?, lng: Double?): Boolean {
        if (lat == null || lng == null) return false
        if (!lat.isFinite() || !lng.isFinite()) return false
        return kotlin.math.abs(lat) <= 90.0 && kotlin.math.abs(lng) <= 180.0
    }

    /**
     * 判断坐标是否处于清远市行政区划提交边界内（与后端 createSpot 校验一致）。
     */
    @JvmStatic
    fun isWithinQingyuanBounds(lat: Double?, lng: Double?): Boolean {
        if (!isValidCoordinate(lat, lng)) return false
        return lat!! in QINGYUAN_MIN_LAT..QINGYUAN_MAX_LAT &&
            lng!! in QINGYUAN_MIN_LNG..QINGYUAN_MAX_LNG
    }

    /**
     * 兼容解析后端返回的 tags 字段（支持 null、空串、JSON 数组字符串、JSONArray）。
     */
    @JvmStatic
    fun parseTags(raw: Any?): List<String> {
        if (raw == null || raw == JSONObject.NULL) return emptyList()
        val array = when (raw) {
            is JSONArray -> raw
            is String -> {
                val trimmed = raw.trim()
                if (trimmed.isEmpty()) return emptyList()
                try {
                    JSONArray(trimmed)
                } catch (_: Exception) {
                    return emptyList()
                }
            }
            else -> return emptyList()
        }
        val out = mutableListOf<String>()
        for (i in 0 until array.length()) {
            val tag = array.optString(i, "").trim()
            if (tag.isNotEmpty() && tag !in out) {
                out.add(tag)
            }
        }
        return out
    }

    /**
     * 规范化图片地址：将站内相对路径（如 /api/images/xxx 或 assets/xxx）补全为受控 HTTPS 同源 URL。
     */
    @JvmStatic
    fun resolveImageUrl(rawUrl: String?, baseOrigin: String = "https://qymap.pages.dev"): String? {
        if (rawUrl.isNullOrBlank() || rawUrl == "null") return null
        val trimmed = rawUrl.trim()
        if (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("data:image/")) {
            return trimmed
        }
        val cleanBase = baseOrigin.trimEnd('/')
        val cleanPath = if (trimmed.startsWith("/")) trimmed else "/$trimmed"
        return "$cleanBase$cleanPath"
    }

    /**
     * 解析并按 ID 去重多页地点 JSON 数据，过滤缺失 ID 与非法坐标点位的图钉标记状态。
     */
    @JvmStatic
    fun parseAndDedupeSpots(pagesJson: List<String>): List<SpotSummary> {
        val seen = LinkedHashMap<String, SpotSummary>()
        for (rawPage in pagesJson) {
            val obj = try {
                JSONObject(rawPage)
            } catch (_: Exception) {
                continue
            }
            val data = obj.optJSONArray("data") ?: continue
            for (i in 0 until data.length()) {
                val item = data.optJSONObject(i) ?: continue
                val rawId = item.opt("id")
                if (rawId == null || rawId == JSONObject.NULL) continue
                val id = rawId.toString().trim()
                if (id.isEmpty() || seen.containsKey(id)) continue

                val latVal = item.optDouble("lat", Double.NaN)
                val lngVal = item.optDouble("lng", Double.NaN)
                val validCoord = isValidCoordinate(latVal, lngVal)
                val rawImage = if (item.isNull("image_url")) null else item.optString("image_url", "")

                seen[id] = SpotSummary(
                    id = id,
                    name = item.optString("name", "").trim(),
                    category = item.optString("category", "scenic").trim(),
                    lat = if (validCoord) latVal else null,
                    lng = if (validCoord) lngVal else null,
                    locationVerified = validCoord,
                    tags = parseTags(item.opt("tags")),
                    imageUrl = resolveImageUrl(rawImage)
                )
            }
        }
        return seen.values.toList()
    }
}
