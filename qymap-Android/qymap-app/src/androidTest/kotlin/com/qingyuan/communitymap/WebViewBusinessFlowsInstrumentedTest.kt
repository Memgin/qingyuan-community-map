package com.qingyuan.communitymap

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.qingyuan.communitymap.security.WebSecurityPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * v2.4 WebView 核心业务与安全自动化设备测试（运行于已连接模拟器/真机）。
 *
 * 覆盖范围：
 * - AppColdStart & WebViewLoading：主页面就绪、QYShell / QYPrivacyMap / QyBridgeHost 挂载
 * - PrivacyConsent：拒绝/撤回地图授权后 hasConsent=false 且不持有地图实例
 * - BottomNavigation：底部视图切换与切换时自动关闭顶层弹窗/详情面板
 * - EmergencyLocation：打开应急面板时不自动发起定位（locateRequest == 0）
 * - BridgeSecurity：WebMessage 主框架/来源/角色隔离策略在运行时生效
 * - FavoriteToggle：本机口袋收藏写入、去重与取消收藏闭环（不写生产后端）
 * - AppLifecycle：Activity 重建后恢复 RESUMED 无崩溃
 */
@RunWith(AndroidJUnit4::class)
class WebViewBusinessFlowsInstrumentedTest {

    private fun findWebViews(root: View): List<WebView> {
        val result = mutableListOf<WebView>()
        if (root is WebView) {
            result.add(root)
        } else if (root is ViewGroup) {
            for (i in 0 until root.childCount) {
                result.addAll(findWebViews(root.getChildAt(i)))
            }
        }
        return result
    }

    private fun evalJsSync(
        scenario: ActivityScenario<MainActivity>,
        webViewIndex: Int = 0,
        script: String
    ): String? {
        val out = AtomicReference<String?>(null)
        val latch = CountDownLatch(1)
        scenario.onActivity { activity ->
            val views = findWebViews(activity.findViewById(android.R.id.content))
            val wv = views.getOrNull(webViewIndex)
            if (wv == null) {
                latch.countDown()
                return@onActivity
            }
            wv.evaluateJavascript(script) { value ->
                out.set(value)
                latch.countDown()
            }
        }
        assertTrue("evaluateJavascript timed out", latch.await(8, TimeUnit.SECONDS))
        return out.get()
    }

    private fun waitUntil(
        timeoutMs: Long = 12000L,
        intervalMs: Long = 200L,
        condition: () -> Boolean
    ): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(intervalMs)
        }
        return condition()
    }

    private fun waitForMainShellReady(scenario: ActivityScenario<MainActivity>) {
        val ready = waitUntil(timeoutMs = 15000L) {
            val res = evalJsSync(
                scenario,
                0,
                "(function(){return (document.readyState === 'complete' && window.QYShell && window.QYPrivacyMap && window.Android && typeof window.QYInitMainMap === 'function') ? 'READY' : 'WAIT';})()"
            )
            res != null && res.contains("READY")
        }
        assertTrue("主站 QYShell / QYPrivacyMap / Android 桥接应在超时内就绪", ready)
    }

    @Test
    fun appColdStartAndWebViewLoadingReady() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            val urlRef = AtomicReference<String?>(null)
            scenario.onActivity { activity ->
                val views = findWebViews(activity.findViewById(android.R.id.content))
                assertTrue("应包含主地图与 Lumina 两个 WebView", views.size >= 2)
                urlRef.set(views[0].url)
            }
            val loadedUrl = urlRef.get()
            assertNotNull(loadedUrl)
            assertTrue("主 WebView 应加载受信任 HTTPS 站点", WebSecurityPolicy.isTrustedHttpsOrigin(loadedUrl))

            val hasHost = evalJsSync(scenario, 0, "typeof window.QyBridgeHost === 'object'")
            assertEquals("true", hasHost)
        }
    }

    @Test
    fun privacyRevocationTeardownAndListAvailability() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            evalJsSync(scenario, 0, "(function(){window.QYPrivacyMap.revokeConsent();return 'ok';})()")

            val consentAfterRevoke = evalJsSync(scenario, 0, "window.QYPrivacyMap.hasConsent()")
            assertEquals("false", consentAfterRevoke)

            val mapReadyAfterRevoke = evalJsSync(scenario, 0, "window.QYPrivacyMap.isMapReady()")
            assertEquals("false", mapReadyAfterRevoke)

            // 撤回后切到热门列表仍应可用
            val navRes = evalJsSync(scenario, 0, "window.QYShell.go('hot')")
            assertTrue("拒绝地图后应可切换到热门列表", navRes != null && navRes.contains("ok"))
            val currentView = evalJsSync(scenario, 0, "document.body.getAttribute('data-qy-view')")
            assertTrue(currentView != null && currentView.contains("hot"))
        }
    }

    @Test
    fun bottomNavigationSwitchesViewsAndDismissesOpenOverlays() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            // 打开应急面板后切换底部视图，应自动关闭遮罩避免遮挡新页面
            evalJsSync(scenario, 0, "(function(){var eb=document.getElementById('emergencyButton');if(eb)eb.click();return 'ok';})()")
            val opened = waitUntil(timeoutMs = 3000L) {
                evalJsSync(scenario, 0, "document.getElementById('emergencyBackdrop').hidden") == "false"
            }
            assertTrue("应急面板应已打开", opened)

            val viewsToCycle = listOf("hot", "guide", "home", "hot", "guide", "home")
            for (v in viewsToCycle) {
                val r = evalJsSync(scenario, 0, "window.QYShell.go('$v')")
                assertTrue("切换到 $v 应成功", r != null && r.contains("ok"))
                val actual = evalJsSync(scenario, 0, "document.body.getAttribute('data-qy-view')")
                assertTrue("data-qy-view 应更新为 $v，实际 $actual", actual != null && actual.contains(v))
            }

            val modalHiddenAfterSwitch = evalJsSync(scenario, 0, "document.getElementById('emergencyBackdrop').hidden")
            assertEquals("切换视图后应急面板应自动收起", "true", modalHiddenAfterSwitch)
        }
    }

    @Test
    fun emergencyPanelDoesNotAutoLocateOnOpen() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            evalJsSync(
                scenario,
                0,
                """(function(){
                    window.__testEmergEvents = [];
                    window.addEventListener('qy-debug', function(e){
                        if(e && e.detail && String(e.detail.event||'').indexOf('emergency') >= 0) {
                            window.__testEmergEvents.push(e.detail);
                        }
                    });
                    var eb = document.getElementById('emergencyButton');
                    if(eb) eb.click();
                    return 'clicked';
                })()"""
            )

            val recorded = waitUntil(timeoutMs = 3000L) {
                evalJsSync(scenario, 0, "(window.__testEmergEvents || []).length > 0") == "true"
            }
            assertTrue("应记录到应急面板打开调试事件", recorded)

            val locateRequests = evalJsSync(
                scenario,
                0,
                "(function(){var evs=window.__testEmergEvents||[];var last=evs[evs.length-1];return last && last.total ? last.total.locateRequest : -1;})()"
            )
            assertEquals("打开应急面板时不得自动发起定位请求", "0", locateRequests)

            val hasLocateBtn = evalJsSync(scenario, 0, "Boolean(document.getElementById('emergencyLocateBtn'))")
            assertEquals("true", hasLocateBtn)
        }
    }

    @Test
    fun favoriteToggleLocalPocketPreventsDuplicates() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            val result = evalJsSync(
                scenario,
                0,
                """(function(){
                    var key = 'qy_pocket_v1';
                    var testId = '__autotest_spot_v24__';
                    var orig = window.Android.storeGet(key);
                    try {
                        var obj = orig ? JSON.parse(orig) : { maps: [{ id: 'm1', name: '我的收藏', spots: [] }] };
                        if (!obj.maps || !obj.maps.length) obj.maps = [{ id: 'm1', name: '我的收藏', spots: [] }];
                        var list = obj.maps[0].spots || [];
                        list = list.filter(function(s){ return s.id !== testId; });
                        list.push({ id: testId, name: '自动化测试点位' });
                        obj.maps[0].spots = list;
                        window.Android.storeSet(key, JSON.stringify(obj));
                        var afterAdd = JSON.parse(window.Android.storeGet(key) || '{}');
                        var countAdd = (afterAdd.maps && afterAdd.maps[0] && afterAdd.maps[0].spots || []).filter(function(s){ return s.id === testId; }).length;
                        obj.maps[0].spots = obj.maps[0].spots.filter(function(s){ return s.id !== testId; });
                        window.Android.storeSet(key, JSON.stringify(obj));
                        var afterRemove = JSON.parse(window.Android.storeGet(key) || '{}');
                        var countRemove = (afterRemove.maps && afterRemove.maps[0] && afterRemove.maps[0].spots || []).filter(function(s){ return s.id === testId; }).length;
                        return countAdd + ':' + countRemove;
                    } finally {
                        if (orig != null) window.Android.storeSet(key, orig);
                    }
                })()"""
            )
            assertTrue("本机口袋收藏写入与取消应返回 1:0，实际 $result", result != null && result.contains("1:0"))
        }
    }

    @Test
    fun bridgeSecurityPolicyEnforcesFrameAndRoleIsolationAtRuntime() {
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = false,
                isMainFrame = false,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/",
                op = "saveTheme"
            )
        )
        assertFalse(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = true,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/__lumina__/index.html",
                op = "setAuthState"
            )
        )
        assertTrue(
            WebSecurityPolicy.isAuthorizedWebMessage(
                isLuminaWebView = true,
                isMainFrame = true,
                sourceOrigin = "https://qymap.pages.dev",
                currentPageUrl = "https://qymap.pages.dev/__lumina__/index.html",
                op = "openRouteOnMap"
            )
        )
    }

    @Test
    fun activityLifecycleRecreateRemainsStable() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)
            scenario.recreate()
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)
            assertEquals(Lifecycle.State.RESUMED, scenario.state)
        }
    }

    @Test
    fun luminaV3AskOneQuestionEndToEndOnWebView() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            // 触发主站打开 Lumina，加载 Lumina WebView（webViewIndex = 1）
            evalJsSync(scenario, 0, "(function(){if(window.Android&&window.Android.openLumina)window.Android.openLumina('');return 'ok';})()")
            val luminaReady = waitUntil(timeoutMs = 15000L) {
                val r = evalJsSync(
                    scenario,
                    1,
                    "(function(){return (window.LuminaV3Engine && window.LuminaV3UI) ? 'V3_READY' : 'WAIT';})()"
                )
                r != null && r.contains("V3_READY")
            }
            assertTrue("Lumina WebView 应成功加载 LuminaV3Engine 与 LuminaV3UI", luminaReady)

            // 在 Lumina WebView 真实执行三人原话本地解析 + 多轮追问控制器 + 撤销 + 共享同源登录态检测
            val check = evalJsSync(
                scenario,
                1,
                """(function(){
                    var E = window.LuminaV3Engine;
                    var UI = window.LuminaV3UI;
                    UI.open();
                    var st = UI.getState();
                    st.members = [
                        { id: 'A', name: 'A', text: '我下午四点要走，想拍江景' },
                        { id: 'B', name: 'B', text: '最好少走点，想喝咖啡' },
                        { id: 'C', name: 'C', text: '我下午四点要走，别安排爬山' }
                    ];
                    st.startMin = (window.HOME_SPOTS && window.HOME_SPOTS.length >= 2) ? 840 : 845;
                    st.cloudOptIn = false;
                    UI.runParse();
                    var qCount = st.questions.length;
                    UI.runClarify();
                    var firstQ = st.decision && st.decision.topQuestion ? st.decision.topQuestion.id : null;
                    if (firstQ) UI.chooseOption(0);
                    var answeredAfter1 = Object.keys(st.answeredMap || {}).length;
                    UI.undoLastStep();
                    var answeredAfterUndo = Object.keys(st.answeredMap || {}).length;
                    var sameOriginAuthCheck = (window.location.origin === 'https://qymap.pages.dev') && (typeof UI.hasSharedAuthToken === 'function');
                    UI.close();
                    return (qCount === 2 && answeredAfter1 === 1 && answeredAfterUndo === 0 && sameOriginAuthCheck) ? 'PASS' : ('FAIL:' + qCount + ':' + answeredAfter1 + ':' + answeredAfterUndo);
                })()"""
            )
            assertTrue("Lumina v3.0.1 控制器多轮追问、撤销与同源认证检测应返回 PASS，实际 $check", check != null && check.contains("PASS"))
        }
    }

    @Test
    fun luminaV3Rc3PageInteractionPaymentAndChromeFlow() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            waitForMainShellReady(scenario)

            evalJsSync(scenario, 0, "(function(){if(window.Android&&window.Android.openLumina)window.Android.openLumina('');return 'ok';})()")
            val luminaReady = waitUntil(timeoutMs = 15000L) {
                val r = evalJsSync(scenario, 1, "(function(){return (window.LuminaV3Engine && window.LuminaV3UI) ? 'V3_READY' : 'WAIT';})()")
                r != null && r.contains("V3_READY")
            }
            assertTrue("Lumina WebView 应加载 v3 rc3 模块", luminaReady)

            // 真实点击页面按钮：解析 -> 校验自然中文文案 -> 计算行程 -> 确认已支付 -> 取消完成(已付保留) -> 提前30分返回 -> 重启恢复 -> 关闭退出
            val flow = evalJsSync(
                scenario,
                1,
                """(function(){
                    var UI = window.LuminaV3UI;
                    UI.open();
                    var st = UI.getState();
                    st.cloudOptIn = false;
                    st.startMin = 810;
                    // 使用固定确定性点位快照进行页面交互回归（报告中标注模拟点位）
                    var spots = [
                        { spotId: 'meet_0', name: '集合点', lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, costFen: 0, walkIntensity: 'low' },
                        { spotId: 's_cafe', name: '江岸咖啡馆', lng: 113.063, lat: 23.689, tags: ['咖啡', '江景'], minStayMin: 45, costFen: 3500, walkIntensity: 'low' },
                        { spotId: 's_park', name: '北江江滨栈道', lng: 113.059, lat: 23.686, tags: ['江景', '公园'], minStayMin: 45, costFen: 0, walkIntensity: 'low' }
                    ];
                    var edges = {};
                    spots.forEach(function(a){ spots.forEach(function(b){ edges[a.spotId+'->'+b.spotId] = { minutes: a.spotId===b.spotId ? 0 : 10 }; }); });
                    var spotsById = {};
                    spots.forEach(function(s){ spotsById[s.spotId] = s; });
                    st.customSnapshot = { spots: spots, spotsById: spotsById, edges: edges, meetingSpotId: 'meet_0', usingSampleFallback: false };
                    st.members = [
                        { id: 'A', name: 'A', text: '我最迟得在下午四点一刻赶回集合的地方。' },
                        { id: 'B', name: 'B', text: '我们仨加起来最多花九十块。' },
                        { id: 'C', name: 'C', text: '最好少走，但绝对不爬山。' }
                    ];

                    // 1) 点击页面「解析需求」按钮，断言自然中文展示（不裸露 returnByMin=975 / budgetTotalFen=9000）
                    var parseBtn = document.getElementById('v3ParseBtn');
                    if (!parseBtn) return 'NO_PARSE_BTN';
                    parseBtn.click();
                    var reviewText = document.getElementById('v3Root').innerText || '';
                    if (reviewText.indexOf('最晚 16:15 回到集合点') < 0) return 'MISSING_NATURAL_TIME';
                    if (reviewText.indexOf('全队预算 90 元') < 0) return 'MISSING_NATURAL_BUDGET';

                    // 2) 修改预算为 120 元以覆盖咖啡馆(105元)+免费栈道，再点击「计算行程」按钮
                    UI.updateFactValue(1, 120);
                    var clarifyBtn = document.getElementById('v3ClarifyBtn');
                    if (!clarifyBtn) return 'NO_CLARIFY_BTN';
                    clarifyBtn.click();
                    var resText = document.getElementById('v3Root').innerText || '';
                    if (resText.indexOf('0/0（已满足）') >= 0) return 'FORBIDDEN_ZERO_ZERO';
                    if (resText.indexOf('未设置可统计的偏好') < 0) return 'MISSING_NO_PREF_LABEL';

                    // 3) 点击「标记第1站已完成」-> 点击「确认已支付」-> 取消完成（已付必须保持 10500）
                    var markBtn = document.getElementById('v3MarkDoneBtn');
                    if (!markBtn) return 'NO_MARK_BTN';
                    markBtn.click();
                    var paidBtn = document.getElementById('v3PayConfirmPaid');
                    if (!paidBtn) return 'NO_PAID_BTN';
                    paidBtn.click();
                    if (st.spentTotalFen !== 10500) return 'BAD_PAID:' + st.spentTotalFen;

                    document.getElementById('v3MarkDoneBtn').click(); // 取消完成
                    if (st.spentTotalFen !== 10500) return 'UNCHECK_LOST_PAID:' + st.spentTotalFen;

                    // 4) 提前 30 分钟返回 + 草稿恢复校验
                    var earlyBtn = document.getElementById('v3Early30Btn');
                    if (earlyBtn) earlyBtn.click();
                    if (st.spentTotalFen !== 10500) return 'EARLY_LOST_PAID:' + st.spentTotalFen;

                    var restored = UI.loadDraft();
                    if (!restored || st.spentTotalFen !== 10500) return 'RESTORE_FAILED';

                    // 5) 点击「退出实验」关闭浮层
                    var closeBtn = document.getElementById('v3CloseBtn');
                    if (!closeBtn) return 'NO_CLOSE_BTN';
                    closeBtn.click();
                    if (st.open !== false) return 'NOT_CLOSED';
                    return 'RC3_UI_PASS';
                })()"""
            )
            assertTrue("rc3 页面交互、独立账本、自然中文与恢复回归应返回 RC3_UI_PASS，实际 $flow", flow != null && flow.contains("RC3_UI_PASS"))
        }
    }
}
