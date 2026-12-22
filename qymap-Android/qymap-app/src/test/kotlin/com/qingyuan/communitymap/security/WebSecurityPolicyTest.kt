package com.qingyuan.communitymap.security

import com.qingyuan.communitymap.security.WebSecurityPolicy.LocationGrantLevel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebSecurityPolicyTest {

    @Test
    fun `trusted https origin accepts exact qymap host and rejects spoofed or cleartext hosts`() {
        assertTrue(WebSecurityPolicy.isTrustedHttpsOrigin("https://qymap.pages.dev"))
        assertTrue(WebSecurityPolicy.isTrustedHttpsOrigin("https://qymap.pages.dev/index.html?view=map"))
        assertFalse(WebSecurityPolicy.isTrustedHttpsOrigin("http://qymap.pages.dev/"))
        assertFalse(WebSecurityPolicy.isTrustedHttpsOrigin("https://evil-qymap.pages.dev/"))
        assertFalse(WebSecurityPolicy.isTrustedHttpsOrigin("https://sub.qymap.pages.dev/"))
        assertFalse(WebSecurityPolicy.isTrustedHttpsOrigin("https://qymap.pages.dev:8443/"))
        assertFalse(WebSecurityPolicy.isTrustedHttpsOrigin("file:///android_asset/www/index.html"))
        assertFalse(WebSecurityPolicy.isTrustedHttpsOrigin("javascript:alert(1)"))
    }

    @Test
    fun `trusted lumina url accepts controlled https path and fallback asset url only`() {
        assertTrue(WebSecurityPolicy.isTrustedLuminaUrl("https://qymap.pages.dev/__lumina__/index.html"))
        assertTrue(WebSecurityPolicy.isTrustedLuminaUrl("file:///android_asset/lumina/index.html"))
        assertFalse(WebSecurityPolicy.isTrustedLuminaUrl("file:///android_asset/www/index.html"))
        assertFalse(WebSecurityPolicy.isTrustedLuminaUrl("https://attacker.example/__lumina__/index.html"))
    }

    @Test
    fun `location permission evaluation distinguishes precise approximate and denied`() {
        val perms = arrayOf(
            "android.permission.ACCESS_FINE_LOCATION",
            "android.permission.ACCESS_COARSE_LOCATION"
        )
        assertEquals(
            LocationGrantLevel.PRECISE,
            WebSecurityPolicy.evaluateLocationPermissions(perms, intArrayOf(0, 0))
        )
        // Android 12+ 用户仅授予大致位置时：grantResults[0] = -1, grantResults[1] = 0
        assertEquals(
            LocationGrantLevel.APPROXIMATE,
            WebSecurityPolicy.evaluateLocationPermissions(perms, intArrayOf(-1, 0))
        )
        assertEquals(
            LocationGrantLevel.DENIED,
            WebSecurityPolicy.evaluateLocationPermissions(perms, intArrayOf(-1, -1))
        )
        assertEquals(
            LocationGrantLevel.DENIED,
            WebSecurityPolicy.evaluateLocationPermissions(emptyArray(), intArrayOf())
        )
    }

    @Test
    fun `geolocation origin check requires foreground map tab and trusted page`() {
        assertTrue(
            WebSecurityPolicy.shouldAllowGeolocationOrigin(
                origin = "https://qymap.pages.dev",
                currentMapUrl = "https://qymap.pages.dev/index.html",
                isMapTabVisible = true
            )
        )
        assertFalse(
            WebSecurityPolicy.shouldAllowGeolocationOrigin(
                origin = "https://qymap.pages.dev",
                currentMapUrl = "https://qymap.pages.dev/index.html",
                isMapTabVisible = false
            )
        )
        assertFalse(
            WebSecurityPolicy.shouldAllowGeolocationOrigin(
                origin = "https://webapi.amap.com",
                currentMapUrl = "https://qymap.pages.dev/index.html",
                isMapTabVisible = true
            )
        )
    }

    @Test
    fun `asset path resolution blocks directory traversal and api routes`() {
        assertEquals("index.html", WebSecurityPolicy.resolveSafeAssetKey("/"))
        assertEquals("shell.js", WebSecurityPolicy.resolveSafeAssetKey("/shell.js"))
        assertNull(WebSecurityPolicy.resolveSafeAssetKey("/api/spots"))
        assertNull(WebSecurityPolicy.resolveSafeAssetKey("/../qymap.keystore"))
        assertNull(WebSecurityPolicy.resolveSafeAssetKey("/vendor/..\\secret"))
    }

    @Test
    fun `external scheme and bridge payload guards block unsafe inputs`() {
        assertTrue(WebSecurityPolicy.isAllowedExternalScheme("https://uri.amap.com/navigation"))
        assertTrue(WebSecurityPolicy.isAllowedExternalScheme("tel:120"))
        assertTrue(WebSecurityPolicy.isAllowedExternalScheme("sms:13800138000?body=SOS"))
        assertFalse(WebSecurityPolicy.isAllowedExternalScheme("javascript:alert(1)"))
        assertFalse(WebSecurityPolicy.isAllowedExternalScheme("file:///sdcard/Download/a.html"))
        assertFalse(WebSecurityPolicy.isAllowedExternalScheme("intent://scan/#Intent;end"))

        assertEquals("guide", WebSecurityPolicy.sanitizeShellView("guide"))
        assertNull(WebSecurityPolicy.sanitizeShellView("guide');alert(1);//"))

        assertNull(WebSecurityPolicy.sanitizeSharePayload("title", "   "))
        val payload = WebSecurityPolicy.sanitizeSharePayload("标题", "内容")
        assertNotNull(payload)
        assertEquals("标题", payload?.first)
    }

    @Test
    fun `bridge op whitelist only allows sanctioned operations`() {
        assertEquals("shareText", WebSecurityPolicy.sanitizeBridgeOp("shareText"))
        assertEquals("reloadMap", WebSecurityPolicy.sanitizeBridgeOp(" reloadMap "))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp("evaluateJavascript"))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp("loadUrl"))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp("shareText');alert(1);//"))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp(null))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp(""))
        // 第三轮新增白名单：指定应用分享 / 口袋数据 / 路线投屏 / 打开 Lumina 页
        assertEquals("shareTo", WebSecurityPolicy.sanitizeBridgeOp("shareTo"))
        assertEquals("storeGet", WebSecurityPolicy.sanitizeBridgeOp("storeGet"))
        assertEquals("storeSet", WebSecurityPolicy.sanitizeBridgeOp("storeSet"))
        assertEquals("getHomeSpots", WebSecurityPolicy.sanitizeBridgeOp("getHomeSpots"))
        assertEquals("setHomeSpots", WebSecurityPolicy.sanitizeBridgeOp("setHomeSpots"))
        assertEquals("openRouteOnMap", WebSecurityPolicy.sanitizeBridgeOp("openRouteOnMap"))
        assertEquals("openLumina", WebSecurityPolicy.sanitizeBridgeOp("openLumina"))
        // 未在白名单内的危险方法仍被拒绝
        assertNull(WebSecurityPolicy.sanitizeBridgeOp("deleteAllData"))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp("openUrl"))
        assertNull(WebSecurityPolicy.sanitizeBridgeOp("execShell"))
    }

    @Test
    fun `bridge payload size guard rejects empty and oversized messages`() {
        assertFalse(WebSecurityPolicy.isValidBridgePayloadSize(null))
        assertFalse(WebSecurityPolicy.isValidBridgePayloadSize(""))
        assertTrue(WebSecurityPolicy.isValidBridgePayloadSize("""{"op":"pageReady"}"""))
        assertFalse(
            WebSecurityPolicy.isValidBridgePayloadSize("a".repeat(WebSecurityPolicy.MAX_BRIDGE_PAYLOAD_LENGTH + 1))
        )
        assertTrue(
            WebSecurityPolicy.isValidBridgePayloadSize("a".repeat(WebSecurityPolicy.MAX_BRIDGE_PAYLOAD_LENGTH))
        )
    }

    @Test
    fun `web message authorization requires main frame and strict origin plus page match`() {
        // Map WebView: main frame + trusted origin + trusted page + allowed op -> PASS
        assertTrue(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = false,
                isMainFrame = true,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/index.html",
                op = "saveTheme"
            )
        )
        // Subframe (isMainFrame = false) -> REJECT even on trusted origin & page
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = false,
                isMainFrame = false,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/index.html",
                op = "saveTheme"
            )
        )
        // Untrusted sourceOrigin even if currentPageUrl is trusted -> REJECT (fixes loose OR logic)
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = false,
                isMainFrame = true,
                sourceOrigin = "https://evil.example",
                currentPageUrl = "https://qymap.pages.dev/index.html",
                op = "shareText"
            )
        )
        // Trusted sourceOrigin but untrusted currentPageUrl -> REJECT
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = false,
                isMainFrame = true,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://evil.example/index.html",
                op = "shareText"
            )
        )
        // Non-standard port on sourceOrigin -> REJECT
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = false,
                isMainFrame = true,
                sourceOrigin = "https://qymap.pages.dev:8443",
                currentPageUrl = "https://qymap.pages.dev/index.html",
                op = "pageReady"
            )
        )
    }

    @Test
    fun `lumina web message enforces path check on page and role-based op isolation`() {
        // Lumina HTTPS: sourceOrigin has no path, currentPageUrl has /__lumina__/ path -> PASS for allowed ops
        val luminaAllowed = listOf(
            "storeGet", "storeSet", "getHomeSpots", "setHomeSpots",
            "openRouteOnMap", "shareText", "shareTo"
        )
        for (op in luminaAllowed) {
            assertTrue(
                "Lumina should allow $op",
                WebSecurityPolicy.isAuthorizedWebMessage(
                    isLuminaWebView = true,
                    isMainFrame = true,
                    sourceOrigin = "https://qymap.pages.dev",
                    currentPageUrl = "https://qymap.pages.dev/__lumina__/index.html",
                    op = op
                )
            )
        }
        // Lumina MUST NOT invoke Map-only privileged ops
        val mapOnlyOps = listOf(
            "setAuthState", "saveTheme", "applyAndReload", "setChromeHidden",
            "setMapPrivacyAccepted", "openLumina", "reloadMap", "pageReady", "onViewChange"
        )
        for (op in mapOnlyOps) {
            assertFalse(
                "Lumina must reject Map-only op $op",
                WebSecurityPolicy.isAuthorizedWebMessage(
                    isLuminaWebView = true,
                    isMainFrame = true,
                    sourceOrigin = "https://qymap.pages.dev",
                    currentPageUrl = "https://qymap.pages.dev/__lumina__/index.html",
                    op = op
                )
            )
        }
        // Lumina WebView on non-lumina HTTPS path -> REJECT
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = true,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/index.html",
                op = "openRouteOnMap"
            )
        )
        // Lumina legacy asset fallback with file:// or null origin -> PASS
        assertTrue(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = true,
                sourceOrigin = "file://",
                currentPageUrl = "file:///android_asset/lumina/index.html",
                op = "openRouteOnMap"
            )
        )
        assertTrue(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = true,
                sourceOrigin = "null",
                currentPageUrl = "file:///android_asset/lumina/index.html",
                op = "storeSet"
            )
        )
        // Lumina subframe or spoofed origin -> REJECT
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = false,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/__lumina__/index.html",
                op = "openRouteOnMap"
            )
        )
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = true,
                sourceOrigin = "https://evil.example",
                currentPageUrl = "file:///android_asset/lumina/index.html",
                op = "storeSet"
            )
        )
        assertFalse(WebSecurityPolicy.isTrustedLuminaUrl("file:///android_asset/lumina/index.html/../secret"))
    }

    @Test
    fun `store key allowlist only permits pocket and home_spots`() {
        assertTrue(WebSecurityPolicy.isAllowedStoreKey("qy_pocket_v1"))
        assertTrue(WebSecurityPolicy.isAllowedStoreKey("home_spots"))
        assertFalse(WebSecurityPolicy.isAllowedStoreKey("auth_token"))
        assertFalse(WebSecurityPolicy.isAllowedStoreKey(""))
        assertFalse(WebSecurityPolicy.isAllowedStoreKey(null))
    }


    /* ---------------- v3.6.1 扩展资源路径解析 ---------------- */

    @Test
    fun `lumina extension key resolves all 27 bundled asset paths`() {
        // 实际随包 27 个资源：1 CSS + 26 JS（含 boot.js）
        val bundled = listOf(
            "extensions/shared/styles.css",
            "extensions/shared/contracts.js",
            "extensions/shared/store.js",
            "extensions/shared/flags.js",
            "extensions/shared/host.js",
            "extensions/v31/redact.js", "extensions/v31/import.js",
            "extensions/v31/capture.js", "extensions/v31/review.js",
            "extensions/v32/sync.js", "extensions/v32/client.js", "extensions/v32/room-view.js",
            "extensions/v33/provider.js", "extensions/v33/cache.js",
            "extensions/v33/matrix.js", "extensions/v33/edge-editor.js",
            "extensions/v34/risk.js", "extensions/v34/timeline.js",
            "extensions/v34/session.js", "extensions/v34/proposal.js",
            "extensions/v35/memory.js", "extensions/v35/confidence.js", "extensions/v35/preferences.js",
            "extensions/v36/protocol.js", "extensions/v36/device-hub.js",
            "extensions/v36/watch-preview.js",
            "extensions/boot.js"
        )
        assertEquals(27, bundled.size)
        bundled.forEach {
            assertEquals(it, WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/$it"))
        }
    }

    @Test
    fun `lumina extension key rejects traversal encoding backslash and bad types`() {
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/../secrets.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/a/../../boot.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/shared/%2e%2e/contract.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/shared\\contract.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions//double//slash.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/shared/"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/shared/host.html"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/shared/hosts.json"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/lumina/extensions/shared/host.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/lumina-v3-engine.js"))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey(""))
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey(null))
        // 路径内空段与点段
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/./boot.js"))
        // 控制字符
        assertNull(WebSecurityPolicy.resolveSafeLuminaExtensionAssetKey("/__lumina__/extensions/shared/h\u0000ost.js"))
    }

    /* ---------------- v3.6.1 同行房间 API 白名单 ---------------- */

    @Test
    fun `lumina room api allowlist matches server route table exactly`() {
        // 精确路径
        assertTrue(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms", "POST"))
        assertTrue(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/join", "POST"))
        assertTrue(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/interpret", "POST"))
        // 房间子动作：GET 快照 / GET 事件 / 其余 POST
        val rid = "room_18a2f_9ab12c34de56"
        assertTrue(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid", "GET"))
        assertTrue(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid/events", "GET"))
        listOf("inputs", "answers", "questions", "publish", "leave", "close").forEach { act ->
            assertTrue(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid/$act", "POST"))
        }
        // 方法不匹配一律拒绝
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/join", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/interpret", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid", "POST"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid/events", "POST"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid/inputs", "GET"))
        // 未注册动作 / 未注册路径拒绝
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid/admin", "POST"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid/inputs/extra", "POST"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/auth/me", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/spots", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/../admin", "GET"))
        // roomId 字符集越界拒绝
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/room%2Fx/snapshot", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/${"x".repeat(81)}", "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest(null, "GET"))
        assertFalse(WebSecurityPolicy.isAllowedLuminaApiRequest("/api/lumina/rooms/$rid", null))
    }

    @Test
    fun `shareImage and saveImage allowlist and dataUrl sanitization`() {
        assertEquals("shareImage", WebSecurityPolicy.sanitizeBridgeOpForWebView(false, "shareImage"))
        assertEquals("saveImage", WebSecurityPolicy.sanitizeBridgeOpForWebView(false, "saveImage"))
        assertEquals("shareImage", WebSecurityPolicy.sanitizeBridgeOpForWebView(true, "shareImage"))
        assertEquals("saveImage", WebSecurityPolicy.sanitizeBridgeOpForWebView(true, "saveImage"))

        val largeImgPayload = "a".repeat(WebSecurityPolicy.MAX_BRIDGE_PAYLOAD_LENGTH + 1024)
        assertFalse(WebSecurityPolicy.isValidBridgePayloadSizeForOp(largeImgPayload, "shareText"))
        assertTrue(WebSecurityPolicy.isValidBridgePayloadSizeForOp(largeImgPayload, "shareImage"))
        assertTrue(WebSecurityPolicy.isValidBridgePayloadSizeForOp(largeImgPayload, "saveImage"))
        assertFalse(
            WebSecurityPolicy.isValidBridgePayloadSizeForOp(
                "a".repeat(WebSecurityPolicy.MAX_SHARE_IMAGE_PAYLOAD_LENGTH + 1),
                "shareImage"
            )
        )

        val validPng = "data:image/png;base64," + "A".repeat(64)
        val parsedPng = WebSecurityPolicy.sanitizeShareImageDataUrl(validPng)
        assertNotNull(parsedPng)
        assertEquals("image/png", parsedPng?.first)

        val validJpg = "data:image/jpeg;base64," + "B".repeat(64)
        val parsedJpg = WebSecurityPolicy.sanitizeShareImageDataUrl(validJpg)
        assertNotNull(parsedJpg)
        assertEquals("image/jpeg", parsedJpg?.first)

        assertNull(WebSecurityPolicy.sanitizeShareImageDataUrl("data:image/svg+xml;base64,PHN2Zz4="))
        assertNull(WebSecurityPolicy.sanitizeShareImageDataUrl("javascript:alert(1)"))
        assertNull(WebSecurityPolicy.sanitizeShareImageDataUrl("data:image/png;base64,short"))
        assertNull(WebSecurityPolicy.sanitizeShareImageDataUrl(null))
    }
}
