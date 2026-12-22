# 04-Android 与 AI 验证（v3.0.1-rc3）

## 一、构建与自动化测试命令实测记录

| 命令 | 退出码 | 实际结果 |
|---|---:|---|
| `node docs/innovation/v3.0.1-rc2/review-cross-batch.cjs` | `0` | 通过（正反序均返回 `no_interruption_needed`, `['A','B']`, 0 元） |
| `node scripts/test-lumina-rc3-cross-batch.mjs` | `0` | 4/4 通过（A01 24/24 & 384/384, A02 120/120, A03, A04） |
| `node scripts/test-lumina-rc3-controller.mjs` | `0` | 5/5 通过（B01–B03 全部账例 + A05） |
| `node scripts/run-rc3-experiments.mjs` | `0` | 30 组（24 基线 + 6 对抗）0 误放行、0 漏解 |
| `node scripts/verify-web-assets.mjs` | `0` | 70/70 通过 |
| `node scripts/test-lumina-rc2-controller.mjs` | `1` | 历史基线仅在被 rc3 替代的旧断言 `C04`（撤销归零）处失败，详见 `02-账本与迁移.md` |
| `.\gradlew.bat projects` | `0` | 确认唯一主模块 `:qymap-app` |
| `.\gradlew.bat :qymap-app:assembleDebug :qymap-app:assembleDebugAndroidTest :qymap-app:testDebugUnitTest :qymap-app:lintDebug :qymap-app:assembleRelease` | `0` | `BUILD SUCCESSFUL`（注：无发布私钥，`assembleRelease` 输出 `qymap-app-release-unsigned.apk`） |
| `.\gradlew.bat :qymap-app:connectedDebugAndroidTest` | `0` | `Medium_Phone_API_37.0` 实测 **12/12 通过、0 失败、0 跳过** |

## 二、Android 自动化测试清单（rc2 → rc3 增量对比）

报告原件：`local-deliverables/v3.0.1-rc3/TestReports/TEST-Medium_Phone_API_37.0(AVD) - 17.xml`

- `AppBundledAssetsInstrumentedTest#verifyPackageIdentityAndBundledAssets`（0.144s）
- `AppLaunchInstrumentedTest#verifyPackageIdentityAndBundledAssets`（0.034s）
- `MainActivityLaunchInstrumentedTest#mainActivityLaunchesAndReachesResumed`（11.123s）
- `WebViewBusinessFlowsInstrumentedTest#appColdStartAndWebViewLoadingReady`（8.892s）
- `WebViewBusinessFlowsInstrumentedTest#bridgeSecurityPolicyEnforcesFrameAndRoleIsolationAtRuntime`（0.000s）
- `WebViewBusinessFlowsInstrumentedTest#emergencyPanelDoesNotAutoLocateOnOpen`（9.863s）
- `WebViewBusinessFlowsInstrumentedTest#privacyRevocationTeardownAndListAvailability`（8.314s）
- `WebViewBusinessFlowsInstrumentedTest#favoriteToggleLocalPocketPreventsDuplicates`（8.388s）
- `WebViewBusinessFlowsInstrumentedTest#bottomNavigationSwitchesViewsAndDismissesOpenOverlays`（13.045s）
- `WebViewBusinessFlowsInstrumentedTest#activityLifecycleRecreateRemainsStable`（12.771s）
- `WebViewBusinessFlowsInstrumentedTest#luminaV3AskOneQuestionEndToEndOnWebView`（13.481s）
- **【rc3 新增】`WebViewBusinessFlowsInstrumentedTest#luminaV3Rc3PageInteractionPaymentAndChromeFlow`（9.623s）**：在真实 `luminaWeb` 中点击页面按钮完成「解析 → 校验自然中文 → 调整预算 → 计算行程 → 校验无 0/0 已满足 → 标记第1站完成并确认已支付 → 取消完成（验证已付 105 元不归零）→ 提前 30 分返程 → 草稿恢复 → 关闭浮层」（使用固定模拟点位快照，确保确定性）。

## 三、真实 AI 链路状态（诚实区分）

- 云端 `/api/lumina/interpret` 与 `deepseek-flash` 接入代码完整保留。
- 本轮 rc3 未在无额外额度授权下重复消耗付费模型额度；**v3.0.1-rc3 新安装包上的真实云端 AI 调用**标注为「待真机/额度授权后补充实测」（rc2 阶段的 `lumina_1797664584682_2` 归档于 `local-deliverables/v3.0.1-rc2/AI-Evidence/real/`，不冒充 rc3 新调用；30 条付费评测未擅自执行）。
