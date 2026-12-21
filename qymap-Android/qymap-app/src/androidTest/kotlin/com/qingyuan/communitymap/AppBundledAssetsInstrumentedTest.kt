package com.qingyuan.communitymap

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.qingyuan.communitymap.security.WebSecurityPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * R4 整改：用例更名以体现真实范围——本类仅验证 APK 打包身份与内置资源清单，
 * 不代表应用已成功启动。真实启动 Activity 的测试见 [MainActivityLaunchInstrumentedTest]。
 */
@RunWith(AndroidJUnit4::class)
class AppBundledAssetsInstrumentedTest {

    @Test
    fun verifyPackageIdentityAndBundledAssets() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        assertEquals("com.qingyuan.communitymap", context.packageName)

        val wwwList = context.assets.list("www")?.toSet().orEmpty()
        assertTrue("Expected index.html in assets/www", "index.html" in wwwList)
        assertTrue("Expected app.js in assets/www", "app.js" in wwwList)
        assertTrue("Expected shell.js in assets/www", "shell.js" in wwwList)
        assertTrue("Expected native-bridge.js in assets/www", "native-bridge.js" in wwwList)

        val luminaList = context.assets.list("lumina")?.toSet().orEmpty()
        assertTrue("Expected index.html in assets/lumina", "index.html" in luminaList)

        assertTrue(WebSecurityPolicy.isTrustedHttpsOrigin(WebSecurityPolicy.MAP_BASE_URL))
    }
}
