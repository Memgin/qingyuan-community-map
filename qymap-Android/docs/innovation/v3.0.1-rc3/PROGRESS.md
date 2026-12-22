# Lumina 同行 v3.0.1-rc3 整改执行进度

> 更新时间：2026-12-19 15:52  
> 当前版本：`versionName = "3.0.1-rc3"`，`versionCode = 26`（`aapt2` 验证通过）  
> 仓库基线提交：`08615b3`（保留所有用户未提交修改，未清数据/未重置）  
> 已验证模拟器：`emulator-5554` (`Medium_Phone_API_37.0`, Android 17 / API 37)

| 阶段 | 内容 | 状态 | 实际结果与证据 |
|---|---|---|---|
| 第一阶段 | 检查源码、复现 rc2 跨批次反例、账本耦合与底栏遮挡根因 | **已完成** | `review-cross-batch.cjs` 成功复现旧版违规（2 项） |
| 第二阶段 | 全局联合求解算法整改（≥5 题 32 联合解释、统一有序候选集、组合/耗时上限、A01–A06 独立回归） | **已完成** | `review-cross-batch.cjs`、`test-lumina-rc3-cross-batch.mjs`（4/4）、`run-rc3-experiments.mjs`（30 组 0 误放行 0 漏解）全部 exit 0 |
| 第三阶段 | 独立费用账本与预算系统整改（`visitId`、`expenseLedger`、幂等支付/退款/更正、部分支付、旧草稿幂等迁移） | **已完成** | `test-lumina-rc3-controller.mjs`（5/5）全部 exit 0 |
| 第四阶段 | Android UI 界面优化（自然中文文案、无偏好文案、费用明细面板、原生管理 `AeroNavBar` 全屏隐藏与恢复） | **已完成** | `MainActivity.java` 不扩大桥权限，实机截图确认零底栏遮挡 |
| 第五阶段 | Android 自动化测试（新增页面真实点击用例）、全量构建/Lint/Release 构建、APK 打包与 SHA-256 校验 | **已完成** | `assembleDebug`/`assembleDebugAndroidTest`/`testDebugUnitTest`/`lintDebug`/`assembleRelease`/`connectedDebugAndroidTest`（12/12 通过，0 失败 0 跳过） |
| 第六阶段 | 整理 6 份 rc3 验收文档并逐步指导真机验证 | **已完成（待队友/用户执行真机验证）** | 见 `01`–`05` 文档与真机逐步操作指引 |
