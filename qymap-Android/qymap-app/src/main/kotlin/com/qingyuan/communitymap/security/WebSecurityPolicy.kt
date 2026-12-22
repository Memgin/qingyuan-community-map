package com.qingyuan.communitymap.security

import java.net.URI
import java.util.Locale

/**
 * WebView 来源校验、定位权限判定与通信桥参数守卫（纯 Kotlin 可单测策略层）
 */
object WebSecurityPolicy {

    const val PRIMARY_HOST = "qymap.pages.dev"
    const val MAP_BASE_URL = "https://qymap.pages.dev/"
    const val LUMINA_HTTPS_URL = "https://qymap.pages.dev/__lumina__/index.html"
    const val LUMINA_LEGACY_ASSET_URL = "file:///android_asset/lumina/index.html"

    const val MAX_SHARE_TITLE_LENGTH = 120
    const val MAX_SHARE_TEXT_LENGTH = 4096
    const val MAX_THEME_JSON_LENGTH = 8192

    /**
     * 通信桥消息载荷上限（WebMessage 通道整包 JSON 体积），防御超大字符串阻塞主线程。
     * 第三轮起包含口袋数据（收藏地点 / 路线草稿 / 出行计划）的整包 JSON 写入（storeSet / setHomeSpots），
     * 实测需要比普通分享文本更大的容量，设为 256KB。
     */
    const val MAX_BRIDGE_PAYLOAD_LENGTH = 262144

    /**
     * 分享/保存卡片图片（shareImage / saveImage）专用载荷上限（1.5MB Base64 封装，约 1MB 图像），
     * 其余常规桥操作仍严格受 MAX_BRIDGE_PAYLOAD_LENGTH（256KB）限制。
     */
    const val MAX_SHARE_IMAGE_PAYLOAD_LENGTH = 1572864

    private val IMAGE_SHARE_OPS = setOf("shareImage", "saveImage")

    /**
     * 主地图 WebView 允许经来源受限 WebMessage 通道调用的桥操作白名单。
     */
    private val MAP_ALLOWED_BRIDGE_OPS = setOf(
        "shareText",
        "shareTo",
        "shareImage",
        "saveImage",
        "storeGet",
        "storeSet",
        "getHomeSpots",
        "setHomeSpots",
        "openRouteOnMap",
        "openLumina",
        "setChromeHidden",
        "setMapPrivacyAccepted",
        "saveTheme",
        "applyAndReload",
        "pageReady",
        "setAuthState",
        "onViewChange",
        "reloadMap"
    )

    /**
     * Lumina WebView 允许经来源受限 WebMessage 通道调用的最小桥操作白名单：
     * 禁止修改主站登录态、隐私开关、主题、导航栏显示或触发主站重载。
     */
    private val LUMINA_ALLOWED_BRIDGE_OPS = setOf(
        "shareText",
        "shareTo",
        "shareImage",
        "saveImage",
        "storeGet",
        "storeSet",
        "getHomeSpots",
        "setHomeSpots",
        "openRouteOnMap",
        // v3.6 扩展层（随手一发 / 守护 / 设备协同）：能力探测缺失时 JS 层降级为手动路径
        "ext36PickImage",
        "ext36Recognize",
        "ext36StartSpeech",
        "ext36CancelSpeech",
        "ext36MobilityEvent",
        "ext36CompanionSend"
    )

    private val ALLOWED_BRIDGE_OPS = MAP_ALLOWED_BRIDGE_OPS

    private val ALLOWED_STORE_KEYS = setOf(
        "qy_pocket_v1",
        "home_spots"
    )

    /**
     * 校验通信桥操作名是否在全局白名单内，防止任意操作名分发进入敏感逻辑。
     */
    @JvmStatic
    fun sanitizeBridgeOp(op: String?): String? {
        val cleaned = op?.trim() ?: return null
        return if (cleaned in ALLOWED_BRIDGE_OPS) cleaned else null
    }

    /**
     * 按 WebView 角色校验通信桥操作名（Map WebView 与 Lumina WebView 权限隔离）。
     */
    @JvmStatic
    fun sanitizeBridgeOpForWebView(isLuminaWebView: Boolean, op: String?): String? {
        val cleaned = op?.trim() ?: return null
        val allowSet = if (isLuminaWebView) LUMINA_ALLOWED_BRIDGE_OPS else MAP_ALLOWED_BRIDGE_OPS
        return if (cleaned in allowSet) cleaned else null
    }

    /**
     * 校验允许通过桥写入 SharedPreferences 的键名白名单。
     */
    @JvmStatic
    fun isAllowedStoreKey(key: String?): Boolean {
        val cleaned = key?.trim() ?: return false
        return cleaned in ALLOWED_STORE_KEYS
    }

    /**
     * 校验通信桥 JSON 载荷体积是否在允许范围内。
     */
    @JvmStatic
    fun isValidBridgePayloadSize(payload: String?): Boolean {
        return payload != null && payload.isNotEmpty() && payload.length <= MAX_BRIDGE_PAYLOAD_LENGTH
    }

    /**
     * 按操作类型校验通信桥载荷体积：仅 shareImage / saveImage 放宽至 1.5MB，其余严格 <= 256KB。
     */
    @JvmStatic
    fun isValidBridgePayloadSizeForOp(payload: String?, op: String?): Boolean {
        if (payload.isNullOrEmpty()) return false
        val limit = if (op != null && op.trim() in IMAGE_SHARE_OPS) {
            MAX_SHARE_IMAGE_PAYLOAD_LENGTH
        } else {
            MAX_BRIDGE_PAYLOAD_LENGTH
        }
        return payload.length <= limit
    }

    /**
     * 校验分享/保存卡片的 DataURL：仅接受 PNG 或 JPEG Base64 图像并限制最大体积。
     * 返回 Pair(mimeType, base64Body)，非法则返回 null。
     */
    @JvmStatic
    fun sanitizeShareImageDataUrl(raw: String?): Pair<String, String>? {
        if (raw.isNullOrBlank() || raw.length > MAX_SHARE_IMAGE_PAYLOAD_LENGTH) return null
        val trimmed = raw.trim()
        val mime: String
        val prefixLen: Int
        when {
            trimmed.startsWith("data:image/png;base64,") -> {
                mime = "image/png"
                prefixLen = "data:image/png;base64,".length
            }
            trimmed.startsWith("data:image/jpeg;base64,") -> {
                mime = "image/jpeg"
                prefixLen = "data:image/jpeg;base64,".length
            }
            else -> return null
        }
        val body = trimmed.substring(prefixLen).trim()
        if (body.length < 32) return null
        return mime to body
    }

    private val ALLOWED_SHELL_VIEWS = setOf(
        "home", "map", "hot", "recent", "all", "guide", "private"
    )

    private val ALLOWED_EXTERNAL_SCHEMES = setOf(
        "https", "http", "tel", "sms", "mailto", "amapuri", "androidamap", "baidumap", "qqmap", "geo"
    )

    private val BLOCKED_SCHEMES = setOf(
        "javascript", "file", "content", "intent"
    )

    enum class LocationGrantLevel {
        PRECISE,
        APPROXIMATE,
        DENIED
    }

    /**
     * 判断 URL 或 Origin 是否属于主应用受信任的同源站点（https://qymap.pages.dev）。
     */
    @JvmStatic
    fun isTrustedHttpsOrigin(rawUrlOrOrigin: String?): Boolean {
        if (rawUrlOrOrigin.isNullOrBlank()) return false
        val uri = parseSafeUri(rawUrlOrOrigin.trim()) ?: return false
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
        if (scheme != "https") return false
        val host = uri.host?.lowercase(Locale.ROOT) ?: return false
        val port = uri.port
        if (port != -1 && port != 443) return false
        return host == PRIMARY_HOST
    }

    /**
     * 判断是否为受信任的离线 Lumina 页面来源（支持受控 HTTPS 路径与兼容回退 asset 路径）。
     */
    @JvmStatic
    fun isTrustedLuminaUrl(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        val trimmed = rawUrl.trim()
        if (trimmed.contains("..")) return false
        if (trimmed == LUMINA_LEGACY_ASSET_URL ||
            trimmed.startsWith("$LUMINA_LEGACY_ASSET_URL?") ||
            trimmed.startsWith("$LUMINA_LEGACY_ASSET_URL#")
        ) {
            return true
        }
        if (!isTrustedHttpsOrigin(trimmed)) return false
        val path = parseSafeUri(trimmed)?.path ?: return false
        return path == "/__lumina__/index.html" || path.startsWith("/__lumina__/")
    }

    /**
     * 判断通信桥调用来源是否可信。
     * @param isLuminaWebView 当前绑定的是否为 Lumina 专用 WebView
     * @param currentFrameUrl 当前可见的主框架 URL
     */
    @JvmStatic
    fun isTrustedBridgeCaller(isLuminaWebView: Boolean, currentFrameUrl: String?): Boolean {
        if (currentFrameUrl.isNullOrBlank()) return false
        return if (isLuminaWebView) {
            isTrustedLuminaUrl(currentFrameUrl)
        } else {
            // 主地图 WebView：允许受控 HTTPS 同源，或断网兜底 data/about 离线页仅触发 reloadMap
            isTrustedHttpsOrigin(currentFrameUrl)
        }
    }

    /**
     * 严格联合校验 WebMessage 的 sourceOrigin（协议/域名/端口）与当前页面完整 URL（含路径）。
     * - sourceOrigin 仅含来源信息，不包含路径；因此不能直接套用需要完整路径的 Lumina URL 规则，
     *   也不能用宽松的 `originTrusted || pageTrusted` 放行任意来源。
     * - Map WebView：sourceOrigin 与 currentPageUrl 必须同时为受信任 HTTPS 同源。
     * - Lumina WebView：
     *   1) HTTPS 模式：currentPageUrl 必须命中 `/__lumina__/` 路径，且 sourceOrigin 为受信任 HTTPS 同源；
     *   2) 本地 asset 回退模式：currentPageUrl 必须为 `file:///android_asset/lumina/index.html`，
     *      且 sourceOrigin 仅允许 `"null"` 或 `"file://"`（WebView 本地文件帧上报的标准来源）。
     */
    @JvmStatic
    fun isTrustedMessageOrigin(
        isLuminaWebView: Boolean,
        sourceOrigin: String?,
        currentPageUrl: String?
    ): Boolean {
        if (sourceOrigin.isNullOrBlank() || currentPageUrl.isNullOrBlank()) return false
        val originTrim = sourceOrigin.trim()
        val pageTrim = currentPageUrl.trim()
        if (!isLuminaWebView) {
            return isTrustedHttpsOrigin(originTrim) && isTrustedHttpsOrigin(pageTrim)
        }
        if (!isTrustedLuminaUrl(pageTrim)) return false
        if (isTrustedHttpsOrigin(pageTrim)) {
            return isTrustedHttpsOrigin(originTrim)
        }
        // Legacy file:///android_asset/lumina/index.html 回退路径
        val lowerOrigin = originTrim.lowercase(Locale.ROOT)
        return lowerOrigin == "null" || lowerOrigin == "file://" || lowerOrigin == "file:///"
    }

    /**
     * WebMessage 完整权限门禁：同时校验主框架身份、WebView 角色操作白名单、sourceOrigin 与当前页面 URL。
     */
    @JvmStatic
    fun isAuthorizedWebMessage(
        isLuminaWebView: Boolean,
        isMainFrame: Boolean,
        sourceOrigin: String?,
        currentPageUrl: String?,
        op: String?
    ): Boolean {
        if (!isMainFrame) return false
        if (sanitizeBridgeOpForWebView(isLuminaWebView, op) == null) return false
        return isTrustedMessageOrigin(isLuminaWebView, sourceOrigin, currentPageUrl)
    }

    /**
     * 判断断网重试桥 reloadMap() 是否允许执行（包括离线兜底页 about:blank / data:text/html）。
     */
    @JvmStatic
    fun canInvokeReloadMap(isLuminaWebView: Boolean, currentFrameUrl: String?): Boolean {
        if (isLuminaWebView) return false
        if (currentFrameUrl.isNullOrBlank()) return true
        val trimmed = currentFrameUrl.trim().lowercase(Locale.ROOT)
        return isTrustedHttpsOrigin(currentFrameUrl) ||
            trimmed == "about:blank" ||
            trimmed.startsWith("data:text/html")
    }

    /**
     * 校验定位权限弹窗请求：必须来自受信任 HTTPS 主站且当前主地图 Tab 处于前台可见状态。
     */
    @JvmStatic
    fun shouldAllowGeolocationOrigin(
        origin: String?,
        currentMapUrl: String?,
        isMapTabVisible: Boolean
    ): Boolean {
        if (!isMapTabVisible) return false
        if (!isTrustedHttpsOrigin(origin)) return false
        if (!isTrustedHttpsOrigin(currentMapUrl)) return false
        return true
    }

    /**
     * 综合判定 Android 12+ 精确与大致定位权限组合，禁止仅依赖 grantResults[0]。
     */
    @JvmStatic
    fun evaluateLocationPermissions(
        permissions: Array<out String>?,
        grantResults: IntArray?,
        grantedConstant: Int = 0 // PackageManager.PERMISSION_GRANTED == 0
    ): LocationGrantLevel {
        if (permissions == null || grantResults == null || permissions.isEmpty() || grantResults.isEmpty()) {
            return LocationGrantLevel.DENIED
        }
        var fineGranted = false
        var coarseGranted = false
        val count = minOf(permissions.size, grantResults.size)
        for (i in 0 until count) {
            if (grantResults[i] == grantedConstant) {
                when (permissions[i]) {
                    "android.permission.ACCESS_FINE_LOCATION" -> fineGranted = true
                    "android.permission.ACCESS_COARSE_LOCATION" -> coarseGranted = true
                }
            }
        }
        return when {
            fineGranted -> LocationGrantLevel.PRECISE
            coarseGranted -> LocationGrantLevel.APPROXIMATE
            else -> LocationGrantLevel.DENIED
        }
    }

    /**
     * 校验外部跳转协议白名单，拦截危险协议（file://、javascript:、content://、intent:// 等）。
     */
    @JvmStatic
    fun isAllowedExternalScheme(rawUrl: String?): Boolean {
        if (rawUrl.isNullOrBlank()) return false
        val uri = parseSafeUri(rawUrl.trim()) ?: return false
        val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return false
        if (scheme in BLOCKED_SCHEMES) return false
        return scheme in ALLOWED_EXTERNAL_SCHEMES
    }

    /**
     * 规范化内置静态资源相对路径，防止路径穿越（`..`）。
     */
    @JvmStatic
    fun resolveSafeAssetKey(rawPath: String?): String? {
        val path = if (rawPath.isNullOrBlank() || rawPath == "/") "/index.html" else rawPath.trim()
        if (path == "/api" || path.startsWith("/api/")) return null
        val normalized = path.removePrefix("/")
        if (normalized.isBlank() || normalized.contains("..") || normalized.contains("\\")) {
            return null
        }
        return normalized
    }

    /* ---------------- v3.6.1 Lumina 扩展资源与同行房间 API 白名单 ---------------- */

    /** Lumina 扩展层允许的静态资源文件类型（仅 JS/CSS；boot.js 亦为 .js）。 */
    private val LUMINA_EXTENSION_FILE_SUFFIXES = setOf(".js", ".mjs", ".css")

    private val LUMINA_EXTENSION_PATH_PREFIX = "/__lumina__/extensions/"

    /**
     * 将 `/__lumina__/extensions/<相对路径>` 解析为 APK `assets/lumina/` 下的安全资源键。
     * 逐段校验：拒绝 `..`、反斜杠、百分号编码、双斜杠、空段/点段、控制字符，
     * 且仅允许 .js/.mjs/.css 文件类型；资源数量由 HTML 实际引用决定，不设固定上限。
     * 返回值形如 `extensions/shared/contracts.js`；非法路径一律返回 null。
     */
    @JvmStatic
    fun resolveSafeLuminaExtensionAssetKey(rawPath: String?): String? {
        if (rawPath.isNullOrBlank()) return null
        val path = rawPath.trim()
        if (!path.startsWith(LUMINA_EXTENSION_PATH_PREFIX)) return null
        val rel = path.removePrefix(LUMINA_EXTENSION_PATH_PREFIX)
        if (rel.isBlank()) return null
        if (rel.contains("..") || rel.contains("\\") || rel.contains("%") || rel.contains("//")) return null
        if (rel.startsWith("/") || rel.endsWith("/")) return null
        val segments = rel.split("/")
        for (seg in segments) {
            if (seg.isBlank() || seg == "." || seg == "..") return null
            if (seg.any { it.code < 0x20 || it.code == 0x7f }) return null
        }
        val lower = rel.lowercase(Locale.ROOT)
        if (LUMINA_EXTENSION_FILE_SUFFIXES.none { lower.endsWith(it) }) return null
        return "extensions/$rel"
    }

    /** 同行房间子动作 → 允许的 HTTP 方法（对照 functions/_lib/api.js 路由表）。 */
    private val LUMINA_ROOM_API_ACTION_METHODS: Map<String, String> = mapOf(
        "events" to "GET",
        "inputs" to "POST",
        "answers" to "POST",
        "questions" to "POST",
        "publish" to "POST",
        "leave" to "POST",
        "close" to "POST"
    )

    /** 精确路径 → 允许的 HTTP 方法（建房 / 加入 / 语义提取）。 */
    private val LUMINA_API_EXACT_METHODS: Map<String, String> = mapOf(
        "/api/lumina/interpret" to "POST",
        "/api/lumina/rooms" to "POST",
        "/api/lumina/rooms/join" to "POST"
    )

    /** 服务端 roomId 形如 room_<hex>_<hex>；客户端仅放行同字符集且长度受限的段。 */
    private val LUMINA_ROOM_ID_PATTERN = Regex("^[A-Za-z0-9_-]{1,80}$")

    /**
     * 判断 Lumina WebView 内发起的同源 API 请求是否在白名单内（路径 + 方法精确匹配）。
     * 仅放行：语义提取、建房、加入、快照、事件、提交输入、回答、定向追问、发布、退出、关闭。
     * 其余 /api/ 路径一律拒绝（由拦截层返回 404），认证头与 POST 正文由网络栈正常携带。
     */
    @JvmStatic
    fun isAllowedLuminaApiRequest(rawPath: String?, method: String?): Boolean {
        if (rawPath.isNullOrBlank() || method.isNullOrBlank()) return false
        val path = rawPath.trim()
        val m = method.trim().uppercase(Locale.ROOT)
        val exact = LUMINA_API_EXACT_METHODS[path]
        if (exact != null) return m == exact
        if (!path.startsWith("/api/lumina/rooms/")) return false
        val rest = path.removePrefix("/api/lumina/rooms/")
        if (rest.isBlank() || rest.endsWith("/")) return false
        val segments = rest.split("/")
        if (segments.size > 2) return false
        if (!LUMINA_ROOM_ID_PATTERN.matches(segments[0])) return false
        if (segments.size == 1) return m == "GET" // 快照
        val allowed = LUMINA_ROOM_API_ACTION_METHODS[segments[1]] ?: return false
        return m == allowed
    }

    /**
     * 校验站点视图名称白名单，防止拼接任意字符串进入 evaluateJavascript。
     */
    @JvmStatic
    fun sanitizeShellView(viewName: String?): String? {
        val cleaned = viewName?.trim()?.lowercase(Locale.ROOT) ?: return null
        return if (cleaned in ALLOWED_SHELL_VIEWS) cleaned else null
    }

    /**
     * 裁剪并校验分享文本长度，避免超大载荷攻击。
     */
    @JvmStatic
    fun sanitizeSharePayload(title: String?, text: String?): Pair<String, String>? {
        val cleanText = text?.trim().orEmpty()
        if (cleanText.isEmpty()) return null
        val safeTitle = title?.trim().orEmpty().take(MAX_SHARE_TITLE_LENGTH)
        val safeText = cleanText.take(MAX_SHARE_TEXT_LENGTH)
        return safeTitle to safeText
    }

    /**
     * 校验主题 JSON 载荷体积，防止异常大字符串阻塞主线程或写满 SharedPreferences。
     */
    @JvmStatic
    fun isValidThemePayloadSize(json: String?): Boolean {
        return json != null && json.length in 2..MAX_THEME_JSON_LENGTH
    }

    private fun parseSafeUri(raw: String): URI? {
        return try {
            URI(raw)
        } catch (_: Exception) {
            null
        }
    }
}
