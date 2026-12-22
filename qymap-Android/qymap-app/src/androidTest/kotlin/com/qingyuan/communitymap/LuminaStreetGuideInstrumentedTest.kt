package com.qingyuan.communitymap

import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * 真实 Android WebView 验收测试：
 * 启动 MainActivity -> 切到「推荐 (guide)」视图 -> 验证街头版 3D 霓窗仔本地加载、眨眼、视线跟随与切页暂停。
 */
@RunWith(AndroidJUnit4::class)
class LuminaStreetGuideInstrumentedTest {

    private fun evalJsSync(scenario: ActivityScenario<MainActivity>, webViewIndex: Int, js: String): String? {
        val out = AtomicReference<String?>(null)
        val latch = CountDownLatch(1)
        scenario.onActivity { activity ->
            val list = ArrayList<WebView>()
            collectWebViews(activity.window.decorView, list)
            val target = list.getOrNull(webViewIndex)
            if (target == null) {
                latch.countDown()
            } else {
                target.evaluateJavascript(js) { value ->
                    out.set(value)
                    latch.countDown()
                }
            }
        }
        latch.await(10, TimeUnit.SECONDS)
        return out.get()
    }

    private fun collectWebViews(view: android.view.View, out: MutableList<WebView>) {
        if (view is WebView) out.add(view)
        if (view is android.view.ViewGroup) {
            for (i in 0 until view.childCount) collectWebViews(view.getChildAt(i), out)
        }
    }

    private fun waitUntil(timeoutMs: Long, predicate: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return true
            Thread.sleep(250L)
        }
        return false
    }

    private fun decodeEvalJson(raw: String?): JSONObject? {
        if (raw.isNullOrBlank() || raw == "null") return null
        return try {
            // evaluateJavascript 返回带引号的 JSON 字符串
            val unwrapped = if (raw.startsWith("\"") && raw.endsWith("\"")) {
                JSONObject("{\"v\":$raw}").getString("v")
            } else {
                raw
            }
            JSONObject(unwrapped)
        } catch (_: Exception) {
            null
        }
    }

    @Test
    fun streetCharacterLoadsBlinksAndTracksGazeInGuideWebView() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)

            val shellReady = waitUntil(15_000L) {
                val r = evalJsSync(scenario, 0, "(function(){return (window.QYShell && window.QYLuminaStreet) ? 'OK' : 'WAIT';})()")
                r != null && r.contains("OK")
            }
            assertTrue("主壳与街头版控制器脚本应在超时内就绪", shellReady)

            // 切换到推荐页（guide）
            evalJsSync(scenario, 0, "(function(){window.QYShell.go('guide');return 'go';})()")

            // 等待本地 48MB 街头版 GLB 在模拟器 WebView 中加载完毕并开始渲染帧
            var latest: JSONObject? = null
            val modelLoaded = waitUntil(35_000L) {
                val raw = evalJsSync(scenario, 0, "(function(){return JSON.stringify(window.QYLuminaStreet.getDebugState());})()")
                latest = decodeEvalJson(raw)
                latest != null && latest!!.optBoolean("loaded", false) && latest!!.optInt("frameCount", 0) >= 3
            }
            assertTrue("街头版 GLB 模型应在 Android WebView 本地加载并渲染帧: $latest", modelLoaded)
            assertEquals("street", latest!!.optString("edition"))
            assertEquals(6, latest!!.optInt("meshCount", 0))
            assertTrue("街头版眼睑系统必须成功绑定", latest!!.optBoolean("eyelidsBound", false))
            assertTrue("不应存在加载错误: ${latest!!.opt("loadError")}", latest!!.isNull("loadError"))

            // 主动触发一次眨眼并验证眨眼包络峰值确实发生（> 0.45）
            evalJsSync(scenario, 0, "(function(){window.QYLuminaStreet.triggerBlink();return 'blink';})()")
            val blinkObserved = waitUntil(3_000L) {
                val raw = evalJsSync(scenario, 0, "(function(){return JSON.stringify(window.QYLuminaStreet.getDebugState());})()")
                latest = decodeEvalJson(raw)
                latest != null && latest!!.optInt("blinkCount", 0) >= 1 && latest!!.optDouble("maxBlinkObserved", 0.0) > 0.45
            }
            assertTrue("街头版角色应完成自然眨眼动作: $latest", blinkObserved)

            // 验证视线跟随：向右看 -> eyeOffset.x 明显为正
            evalJsSync(scenario, 0, "(function(){window.QYLuminaStreet.lookAt(1.1, 0.2, 3000);return 'right';})()")
            val lookedRight = waitUntil(2_500L) {
                val raw = evalJsSync(scenario, 0, "(function(){return JSON.stringify(window.QYLuminaStreet.getDebugState());})()")
                latest = decodeEvalJson(raw)
                val arr = latest?.optJSONArray("eyeOffset")
                arr != null && arr.optDouble(0, 0.0) > 2.0
            }
            assertTrue("视线跟随向右看应驱动瞳孔偏移 eyeOffset.x > 2.0: $latest", lookedRight)

            // 验证视线跟随：向左下看 -> eyeOffset.x 明显为负且 eyeOffset.y 为负
            evalJsSync(scenario, 0, "(function(){window.QYLuminaStreet.lookAt(-1.1, -0.9, 3000);return 'leftdown';})()")
            val lookedLeftDown = waitUntil(2_500L) {
                val raw = evalJsSync(scenario, 0, "(function(){return JSON.stringify(window.QYLuminaStreet.getDebugState());})()")
                latest = decodeEvalJson(raw)
                val arr = latest?.optJSONArray("eyeOffset")
                arr != null && arr.optDouble(0, 0.0) < -2.0 && arr.optDouble(1, 0.0) < -1.0
            }
            assertTrue("视线跟随向左下看应驱动瞳孔偏移 eyeOffset.x < -2.0 且 y < -1.0: $latest", lookedLeftDown)

            // 切回首页后应自动暂停渲染以节省电量
            evalJsSync(scenario, 0, "(function(){window.QYShell.go('home');return 'home';})()")
            Thread.sleep(300L)
            val pausedJson = decodeEvalJson(
                evalJsSync(scenario, 0, "(function(){return JSON.stringify(window.QYLuminaStreet.getDebugState());})()")
            )
            assertFalse("离开推荐页后 3D 渲染循环应暂停", pausedJson?.optBoolean("active", true) ?: true)
        }
    }
}
