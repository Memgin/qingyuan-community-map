# 清远社区共享地图 · Lumina 同行 v3.6.1-rc2 交付与真机验收交接文档

## 1. 版本与最终放行结论

- **当前交付版本**：`versionName = "3.6.1-rc2"`，`versionCode = 28`
- **包名**：`com.qingyuan.communitymap`（未变更）
- **放行结论**：**`v3.6.1-rc2` 阶段性候选版本通过（电脑端源码、算法、账本、后端逻辑、端侧中文 OCR 接入、JVM 单测、Lint 与 APK 构建全部通过）；按用户指令本轮暂时跳过真机检测，真机单机、OCR/语音与双设备房间实测标注为暂缓，暂不宣称正式放行**。

## 2. 完整改动与新增文件清单

### 修改文件（工程本体）
1. `qymap-Android/gradle/libs.versions.toml` — 新增 `androidx-exifinterface:1.4.2`、`mlkit-text-recognition-chinese:16.0.1`。
2. `qymap-Android/qymap-app/build.gradle.kts` — 升级 `versionCode = 28`、`versionName = "3.6.1-rc2"`，引入 ML Kit 端侧中文 OCR 与 ExifInterface 依赖。
3. `qymap-Android/qymap-app/src/main/kotlin/com/qingyuan/communitymap/capture/OcrServiceAdapter.kt` — 实现真实端侧 `MlKitChineseOcrAdapter`、完成回调、取消防过期与 `OcrInputPreparer` EXIF 方向修正。
4. `qymap-Android/qymap-app/src/main/java/com/qingyuan/communitymap/MainActivity.java` — 接入 `MlKitChineseOcrAdapter`、`cancelOcr(token)`、`ocr_done` 事件回传、临时 URI 用后即清与 `onDestroy` 资源释放。
5. `qymap-Android/qymap-app/src/main/assets/lumina/lumina-v3-engine.js` — 新增 `parseYuanToFenStrict`、`dedupeExtraDelays`、`evaluateTripCandidate`；修复 `addLedgerRefund` 剩余可退比例算法、同 ID 改载荷拒绝、`settlementMode` 结清区分；消除 `evaluateRoute` 中 `paidBySpotId` 误抵扣并统一支持 `plannedStays`/`appliedDelays`；增强本地总预算中文解析。
6. `qymap-Android/qymap-app/src/main/assets/lumina/lumina-v3-ui.js` — 稳定 `visitId` 复用、完整 6 维版本向量（`tripId/inputRevision/routeRevision/matrixVersion/ledgerRevision/progressRevision`）、`adoptGuardianProposal` 与账本/进度修改的原子落盘回滚、`setTripAdoptedListener` 落盘后通知。
7. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/v34/proposal.js` — 统一复用 `engine.evaluateTripCandidate`、支持多站协同缩短停留与 6 维版本校验。
8. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/v32/sync.js` — 新增按账号+房间隔离的 `createPersistentOutbox` 持久化待同步队列。
9. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/v32/client.js` — 新增 `publishOrQueue`、`flushOutbox`、`restoreSession`，支持按原 `mutationId` 幂等重放、409 冲突拉新快照、401 停同步与切号隔离。
10. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/v33/matrix.js` — 新增 `setBannedEdge`/`clearBannedEdge`（禁用边绝不回退直线）及按来源隔离缓存查询。
11. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/v36/device-hub.js` — 新增 `bindMember`、`submitWatchAnswerToPhone`（绑定/成员/版本/已读不改线/手机二次确认）。
12. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/boot.js` — 接入原生中文 OCR 选图/取消/`ocr_done` 监听、修复守护 6 维版本传递与计划停留读取、联动持久化房间队列/复盘快照/手表回答确认。
13. `qymap-Android/qymap-app/src/main/assets/lumina/index.html` — 注册 `<script src="extensions/v35/review.js"></script>`。
14. `qymap-Android/scripts/lumina36/run-all.mjs` — 接入 `rc2:ledger`、`rc2:adoption`、`rc2:rooms`、`rc2:modules`（总计 14 项套件）。
15. `functions/_lib/lumina/room-store.js` — 实现串行原子事务队列 `runAtomic` 及故障注入测试辅助。
16. `functions/_lib/lumina/rooms.js` — 全部多步写操作纳入 `withAtomic`、容量上限并发守恒、扩展权威公开路线快照字段、显式输出 `privateBlockedMembers` 且绝不泄漏私密原文。

### 新增文件
1. `qymap-Android/qymap-app/src/main/assets/lumina/extensions/v35/review.js` — 按账号隔离的双快照真实历史复盘模块。
2. `qymap-Android/scripts/lumina36/integration/ledger-rc2.test.mjs` — L01–L05 费用账本与独立核对器测试。
3. `qymap-Android/scripts/lumina36/integration/adoption-rc2.test.mjs` — A01–A03 存储回滚、基准算例与 6 维版本测试。
4. `qymap-Android/scripts/lumina36/integration/rooms-rc2.test.mjs` — R01–R03 多人协同、断网队列与原子事务测试。
5. `qymap-Android/scripts/lumina36/integration/modules-rc2.test.mjs` — M01–M03 六模块真实联动测试。
6. `qymap-Android/qymap-app/src/test/kotlin/com/qingyuan/communitymap/capture/CaptureContractUnitTest.kt` — JVM 单元测试（3 项）。
7. `qymap-Android/qymap-app/src/androidTest/kotlin/com/qingyuan/communitymap/LuminaRc2UiInstrumentedTest.kt` — Android 真机/模拟器 WebView 闭环 Instrumentation 测试。
8. `qymap-Android/docs/innovation/v3.6.1-rc2-gemini/{PROGRESS.md,TEST-REPORT.md,HANDOFF.md}` — 完整交付文档。

## 3. 新交付 APK 与 SHA-256

归档目录：`C:\Users\linmi\Desktop\map\qymap-Android\local-deliverables\v3.6.1-rc2\`

- **Debug APK**：`local-deliverables/v3.6.1-rc2/APK/清远社区共享地图-v3.6.1-rc2-debug.apk`
  - 大小：`51,981,317` bytes（含端侧中文 ML Kit OCR 4 ABI 原生库 + 28 项扩展资源）
  - SHA-256：`40818fa298cff2d578a4e51f9b6169cf6547e3ff240c0369df5aa92ad117918c`
- **AndroidTest APK**：`local-deliverables/v3.6.1-rc2/APK/清远社区共享地图-v3.6.1-rc2-androidTest.apk`
  - 大小：`405,537` bytes
  - SHA-256：`2b321cb5f470ea8b34cac947b73e257ffefe341a494c3ef5efd538cdc58adf36`
- **校验文件**：`local-deliverables/v3.6.1-rc2/SHA256SUMS.txt`
- **测试证据**：`local-deliverables/v3.6.1-rc2/TestReports/`（含 `pre-fix-repro.log`、`run-all-post-fix.log`、`check-wiring.log`、`verify-web-assets.log`、`apk-bundled-check.txt`、`lint-results-debug.html`、`lint-results-release.html`）。

## 4. 尚未完成项（诚实标注）

1. **真机自动化测试（`connectedDebugAndroidTest`）**：当前电脑未连接已授权的测试手机或运行中的模拟器，需连接后执行 `.\gradlew.bat :qymap-app:connectedDebugAndroidTest`。
2. **真机端侧中文 OCR 与系统语音实测**：需在实体 Android 手机上通过系统选择器选取聊天截图验证中文 OCR 识别与取消流程，并验证 `RECORD_AUDIO` 权限与语音听写。
3. **双设备多人同行房间线上实测与测试环境 D1 部署**：按纪律本轮未自动部署 Cloudflare Pages 或执行线上 D1 迁移；待确认测试环境部署后再开展两台手机建房、加入、定向追问、断网补发与路线同步实测。
4. **APK 体积提示**：引入端侧中文 ML Kit OCR 离线模型后 Debug APK 约 49.6 MB（全 4 ABI 打包），后续正式发布可采用 AAB 分 ABI 下发显著减小单设备安装包体积。
