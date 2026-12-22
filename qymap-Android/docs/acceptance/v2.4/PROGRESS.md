# 清远社区共享地图 Android v2.4 整改与验收进度

- **当前版本**：v2.4（`versionCode = 23`，候选稳定版 / 待真机最终复验）
- **基线版本**：v2.3（`versionCode = 22`，包名 `com.qingyuan.communitymap`）
- **更新时间**：2026-12-19

| 阶段 | 任务 | 状态 | 核心结论 |
|---|---|---|---|
| 第一阶段 | 工程检查、环境核对与 v2.3 模拟器基线运行 | 通过 | Gradle 9.6.0 / JDK 23.0.2 / SDK 37.0 / `Medium_Phone_API_37.0` 正常连接；留存基线截图与日志 |
| 第二阶段 | 安全与隐私问题修复（WebMessage / 来源 / 降级桥 / 定位隐私） | 通过 | 修复 `isMainFrame` 误命名与缺失校验、`!originTrusted && !pageTrusted` 过宽逻辑、旧版 WebView 最小降级桥、`lumina/index.html` 未授权预加载高德脚本、隐私撤回取消在途定位 |
| 第三阶段 | 模拟器完整功能测试（T01–T12） | 部分通过（含阻塞项） | T01/T02/T03/T04/T05/T06/T08/T10/T11/T12 核心交互已实测通过；T09 登录写入/发布因无独立测试账号与隔离后端标记为「阻塞」 |
| 第四阶段 | 移动端 UI 体验专项检查与修复 | 通过 | 修复地图图例与应急按钮重叠、切 Tab 未关闭顶层详情/弹窗、隐私弹窗按钮折行、应急求助文本框裁切 |
| 第五阶段 | 补充 Android 设备端自动化测试 | 通过 | 新增 `WebViewBusinessFlowsInstrumentedTest`（7 项真实业务用例），`connectedDebugAndroidTest` 10/10 全部通过 |
| 第六阶段 | Lint 警告治理与全量构建验证 | 通过 | Debug/Release Lint 均 0 Errors；警告从 24 降至 8（源码级警告 16 → 0）；JVM 单测 15/15、Web 审计 67/67 |
| 第七阶段 | v2.4 APK 打包、校验与验收文档交付 | 通过 | 生成 `清远社区共享地图-v2.4-debug.apk`、`SHA256SUMS.txt`、截图、日志、测试报告及 11 份验收文档 |
