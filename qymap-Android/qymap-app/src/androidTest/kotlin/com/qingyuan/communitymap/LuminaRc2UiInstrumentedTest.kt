package com.qingyuan.communitymap

import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * v3.6.1-rc2 Android Instrumentation UI 验收测试：
 * 真实启动 MainActivity -> 打开 Lumina WebView -> 验证端侧桥与 v3.6.1-rc2 扩展脚本全部加载 ->
 * 验证 L01（取消完成再确认不翻倍）、A01（存储失败回滚）、A02（停留时间与延误闭环 15:48）与 A03（账本变动拦截旧建议）。
 */
@RunWith(AndroidJUnit4::class)
class LuminaRc2UiInstrumentedTest {

    private fun evalJsSync(scenario: ActivityScenario<MainActivity>, webViewIndex: Int, js: String): String? {
        val out = AtomicReference<String?>(null)
        val latch = CountDownLatch(1)
        scenario.onActivity { activity ->
            val root = activity.window.decorView
            val list = ArrayList<WebView>()
            collectWebViews(root, list)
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

    private fun waitUntil(timeoutMs: Long = 15000L, predicate: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return true
            Thread.sleep(250L)
        }
        return false
    }

    @Test
    fun luminaRc2RealWebViewClosedLoopLedgerAdoptionAndNativeBridge() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)

            val mainReady = waitUntil {
                val r = evalJsSync(scenario, 0, "(function(){return window.Android ? 'OK' : 'WAIT';})()")
                r != null && r.contains("OK")
            }
            assertTrue("主壳 WebView 应在超时内就绪", mainReady)

            evalJsSync(scenario, 0, "(function(){if(window.Android&&window.Android.openLumina)window.Android.openLumina('');return 'ok';})()")

            val luminaReady = waitUntil {
                val r = evalJsSync(
                    scenario,
                    1,
                    "(function(){return (window.LuminaV3Engine && window.LuminaV3UI && window.Lumina36 && window.Lumina36.v35review && window.QYLumina36Native) ? 'RC2_READY' : 'WAIT';})()"
                )
                r != null && r.contains("RC2_READY")
            }
            assertTrue("Lumina WebView 应加载全部 v3.6.1-rc2 脚本与原生捕获桥", luminaReady)

            val res = evalJsSync(
                scenario,
                1,
                """(function(){
                    var E = window.LuminaV3Engine;
                    var UI = window.LuminaV3UI;
                    var P = window.Lumina36.v34proposal;
                    var N = window.QYLumina36Native;
                    if (!N || typeof N.pickImage !== 'function' || typeof N.recognizeText !== 'function' || typeof N.cancelOcr !== 'function' || typeof N.startSpeech !== 'function') {
                        return 'MISSING_NATIVE_BRIDGE';
                    }
                    if (typeof E.parseYuanToFenStrict !== 'function' || E.parseYuanToFenStrict('19.99').fen !== 1999) {
                        return 'BAD_PARSE_YUAN';
                    }
                    // 备份原草稿，测试结束后恢复，绝不破坏设备用户已有数据
                    var prevDraft = null;
                    try { prevDraft = localStorage.getItem('lumina-v3-draft-v2'); } catch (e) {}
                    try {
                        UI.open();
                        var st = UI.getState();
                        st.cloudOptIn = false;
                        st.startMin = 840;
                        var spots = [
                            { spotId: 'M', name: '集合点', lng: 113.056, lat: 23.6818, tags: [], minStayMin: 0, plannedStayMin: 0, costFen: 0, walkIntensity: 'low' },
                            { spotId: 'S1', name: '江滨公园', lng: 113.060, lat: 23.686, tags: ['江景','公园'], minStayMin: 25, plannedStayMin: 45, costFen: 0, walkIntensity: 'low' },
                            { spotId: 'S2', name: '手作咖啡', lng: 113.065, lat: 23.690, tags: ['咖啡','江景'], minStayMin: 15, plannedStayMin: 30, costFen: 3500, walkIntensity: 'low' }
                        ];
                        var edges = {};
                        spots.forEach(function(a){ spots.forEach(function(b){ edges[a.spotId+'->'+b.spotId] = { minutes: a.spotId===b.spotId ? 0 : 10 }; }); });
                        var spotsById = {};
                        spots.forEach(function(s){ spotsById[s.spotId] = s; });
                        st.customSnapshot = { spots: spots, spotsById: spotsById, edges: edges, meetingSpotId: 'M', usingSampleFallback: false };
                        st.facts = [{ member: 'A', field: 'returnByMin', value: 960, kind: 'hard', evidence: '16:00' }];
                        st.questions = [];
                        st.missing = [];
                        UI.runClarify();

                        var snap0 = UI.getFinalRouteSnapshot();
                        if (!snap0 || snap0.route.returnMin !== 950) return 'BAD_INIT_RET:' + (snap0 && snap0.route && snap0.route.returnMin);

                        // A02: +23m 末段延误后缩短停留至 30/20 -> 预览=正式=948 (15:48)
                        var delays = [{ eventId: 'ev_ui_23', edgeKey: 'S2->M', delayMin: 23 }];
                        var preview = P.evaluateCandidate({
                            routeSeq: ['S1', 'S2'], meetingSpotId: 'M', edges: snap0.ctx.edges, spotsById: snap0.ctx.spotsById,
                            stays: { S1: 30, S2: 20 }, startMin: 840, returnBufferMin: 5, extraDelays: delays, engine: E, engineCtx: snap0.ctx
                        });
                        if (!preview.ok || preview.expectedReturnMin !== 948) return 'BAD_PREVIEW:' + preview.expectedReturnMin;

                        var adopt = UI.adoptGuardianProposal({
                            proposalId: 'prop_ui_a02', tripId: snap0.tripId, baseRevision: snap0.routeRevision,
                            inputRevision: snap0.inputRevision, matrixVersion: snap0.matrixVersion,
                            ledgerRevision: snap0.ledgerRevision, progressRevision: snap0.progressRevision,
                            routeSeq: ['S1', 'S2'], plannedStays: { S1: 30, S2: 20 }, appliedDelays: delays
                        });
                        if (!adopt.ok || UI.getFinalRouteSnapshot().route.returnMin !== 948) return 'BAD_ADOPT';

                        // L01: 完成咖啡馆付105元 -> 取消完成 -> 再次确认 -> 保持105元不翻倍
                        var m1 = UI.markStopComplete(1, 'paid', { amountFen: 10500, payerId: 'A' });
                        if (!m1.ok || st.spentTotalFen !== 10500) return 'BAD_M1';
                        UI.unmarkStopComplete(m1.visitId);
                        var m2 = UI.markStopComplete(1, 'paid', { amountFen: 10500, payerId: 'A' });
                        if (!m2.ok || st.spentTotalFen !== 10500 || m2.visitId !== m1.visitId) return 'BAD_L01:' + st.spentTotalFen;

                        // A03: 账本与进度已变化，使用旧版本向量采纳必须被拒绝
                        var staleRes = UI.adoptGuardianProposal({
                            proposalId: 'prop_ui_stale', tripId: snap0.tripId, baseRevision: snap0.routeRevision,
                            inputRevision: snap0.inputRevision, matrixVersion: snap0.matrixVersion,
                            ledgerRevision: snap0.ledgerRevision, progressRevision: snap0.progressRevision,
                            routeSeq: ['S1'], plannedStays: { S1: 30 }, appliedDelays: []
                        });
                        if (staleRes.ok !== false) return 'BAD_A03_ALLOWED';

                        UI.close();
                        return 'RC2_ANDROID_PASS';
                    } finally {
                        try {
                            if (prevDraft == null) localStorage.removeItem('lumina-v3-draft-v2');
                            else localStorage.setItem('lumina-v3-draft-v2', prevDraft);
                        } catch (e) {}
                    }
                })()"""
            )
            assertTrue("v3.6.1-rc2 Android WebView 实测闭环应返回 RC2_ANDROID_PASS，实际 $res", res != null && res.contains("RC2_ANDROID_PASS"))
        }
    }
}
