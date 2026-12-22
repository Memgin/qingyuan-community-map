package com.qingyuan.communitymap

import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * R4 整改：真实启动 MainActivity 的设备端测试（区别于资源清单检查）。
 *
 * 在已连接设备/模拟器上通过 connectedDebugAndroidTest 运行；验证：
 *  1. Activity 能真实创建并进入 RESUMED 状态（对应主界面可见，非资源断言）；
 *  2. 窗口视图树已建立（根容器存在）；
 *  3. 场景关闭时无崩溃（生命周期完整性）。
 *
 * 说明与范围标注（如实记录，不虚报覆盖）：
 *  - 「拒绝地图服务后列表可用」「应急面板定位调用数为 0」「桥接来源拦截」等
 *    依赖 UI 交互与运行时观测，由真机人工验证（T01～T12）覆盖，不在本自动化范围；
 *  - 本测试不注入模拟响应，不修改设备定位权限状态。
 */
@RunWith(AndroidJUnit4::class)
class MainActivityLaunchInstrumentedTest {

    @Test
    fun mainActivityLaunchesAndReachesResumed() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            scenario.onActivity { activity ->
                assertEquals("com.qingyuan.communitymap", activity.packageName)
                val content: android.view.View = activity.findViewById(android.R.id.content)
                assertTrue("主界面根容器应存在", content != null)
                assertTrue("根容器应已布局且可见", content.visibility == android.view.View.VISIBLE)
            }
            assertEquals(Lifecycle.State.RESUMED, scenario.state)
        }
    }
}
