# Lumina 同行 v3.7.0 功能完整版进度与验收记录

- **版本号**：`versionName = "3.7.0"`、`versionCode = 29`
- **构建产物**：`local-deliverables/v3.7.0/APK/清远社区共享地图-v3.7.0-debug.apk`（52,006,192 字节）
- **APK SHA-256**：`34c10dbd139cf7dcebd110a182b88b1614c729dcb17629bc9917381d97431951`
- **当前环境说明**：未检测到已连接的 ADB 真机/模拟器（`adb devices -l` 为空），线上 Cloudflare Pages 后端未自动部署（遵照约束禁止擅自部署生产环境）。

## 功能状态总表

| 功能名称 | 当前状态 | 实际入口 | 操作路径与结果 | 证据 | 尚缺依赖 |
| --- | --- | --- | --- | --- | --- |
| Lumina 统一首页（9 大正式入口） | 已完成 | 底部导航「Lumina 同行」首页 | 无行程显示新建 Hero，有进行中行程显示状态卡片（下一站/返程/已付/余额）；9 大正式入口默认可见，开发开关收纳至页脚「关于 Lumina 同行」；Android 返回键逐层关闭浮层并恢复底栏 | `boot.js`、`styles.css`、`MainActivity.java`、`check-wiring.mjs` 通过 | 真机/模拟器视觉与触控走查 |
| 多行程管理与再来一次 | 已完成 | 首页「历史行程」/「继续行程」 | 支持新建空白行程、切换、重命名、结束行程，以及「按此路线再来一次」（生成全新 `tripId`、清空旧支付与已完成站） | `lumina-v3-ui.js`、`v370-flows.test.mjs` Flow A 通过 | 真机重启恢复验收 |
| 多模态导入（OCR / 语音 / 粘贴） | 已完成 | 首页「截图/语音导入」或规划页 Step 1 快捷按钮 | 支持真实端侧 ML Kit 中文 OCR、系统语音听写、粘贴聊天整理；识别后可逐行编辑、与上一行合并、切换说话人 A–D 及脱敏预览后一键填回规划页 | `boot.js`、`MainActivity.java`、`OcrServiceAdapter.kt`、`SystemSpeechAdapter.kt` | 真机相册/麦克风权限实测 |
| AI 智能规划与「只问一句」 | 已完成 | 首页「AI 智能规划」 | 支持 2–4 人原话、出发时间、默认关闭的云端 AI 授权开关、条件确认（改金额/改时间/切换全队↔个人与离开↔返回）、跨行程偏好建议条（硬禁忌优先）、只问一句与自填答案、双方案对比 | `lumina-v3-ui.js`、`run-all.mjs` 全量通过 | 云端 AI 线上实时实测（已有 v3.0.1-rc2 实证） |
| 完整交互式费用账本 | 已完成 | 首页「出行账本」或结果页「账本」区块 | 支持记一笔（站点/额外消费、精确按分解析、付款人、均摊/自定义分摊、已结清/部分付款、提交前预览）、部分/全额退款（含降价已结清勾选）、冲销更正账单、重启恢复 | `lumina-v3-ui.js`、`v370-flows.test.mjs` Flow B + `rc2:ledger` 通过 | 真机连续账本交互验收 |
| 多人同行房间全链路 | 已完成（待部署最新 `rooms.js`） | 首页「创建同行房间」/「加入同行房间」 | 建房复制邀请码、入房、本地预解析并勾选 `public` 脱敏结构化共享或 `private` 不共享、房主「汇总并规划」调用 `rankClarificationQuestions` + `registerQuestion`、成员前台轮询接收并 `submitAnswer`、房主发布同步、对端保留独立私人账本、断网队列补发 | `boot.js`、`v32/client.js`、`functions/_lib/lumina/rooms.js`、`v370-flows.test.mjs` Flow C + `rc2:rooms` 通过 | 将更新后的 `functions/_lib/lumina/rooms.js` 部署到 Cloudflare 测试/生产环境后做双手机实测 |
| 步行/驾车道路规划与地图联动 | 已完成 | 首页「路线与交通」/ 结果页「投屏到首页地图」 | 支持步行(`AMap.Walking`)/驾车(`AMap.Driving`)切换、路段距离/耗时/来源展示、单向改时与恢复默认、首页地图投屏条带「导航下一站」与「返回行程」 | `www/app.js`、`lumina-v3-ui.js`、`boot.js`、`verify-web-assets.mjs` 通过 | 真机高德地图网络加载与步行/驾车路径绘制验收 |
| AI 行程守护与动态调线 | 已完成 | 首页「行程守护」/ 结果页「🛡️ 开始守护」 | 开始守护、到达、记消费、离站、暂停/继续、上报延误、预览方案、确认采纳同步更新地图/账本摘要/房间/复盘/手表、撤销、结束并进入复盘 | `boot.js`、`rc2:adoption`、`v34/guardian.test.mjs` 通过 | 真机端到端演练 |
| 偏好记忆与真实双快照复盘 | 已完成 | 首页「偏好记忆」/「历史行程」 | 默认关闭跨行程记忆，主动保存后按账号隔离并在规划页提供「加入本次规划 / 忽略」（硬禁忌优先）；基于真实初始/最终快照与账本生成复盘，支持脱敏分享 | `boot.js`、`lumina-v3-ui.js`、`v35/memory.test.mjs`、`v370-flows.test.mjs` 通过 | 真机切号隔离实测 |
| 设备协同（手机 ↔ 模拟手表） | 已完成（开发预览模拟手表） | 首页「设备协同」 | 明确标注「【模拟手表（开发预览）】」，基于真实当前行程下发下一站提醒与定向追问；手表已读不改路线，手表选答后手机弹出二次确认卡并调用真实 `chooseOption` | `boot.js`、`v36/companion.test.mjs`、`rc2:modules` 通过 | 真实 OPPO / Wear 手表 SDK 接入与真机蓝牙联调 |

## 三条演示流程自动化验证结果

- **Flow A（单人组织多人全链路）**：通过（Node VM 实跑 `lumina-v3-ui.js` + `lumina-v3-engine.js`：建新行程 → 解析/只问一句 → 切步行模式投屏 → 记账 → 脱敏分享 → 结束复盘 → 再来一次新 `tripId` 空账本）。
- **Flow B（完整交互式账本全链路）**：通过（部分付款 40 元 → 补付 65 元结清 → 反复勾选完成不翻倍保持 105 元 → 部分退款 15 元变 90 元 → 自定义分摊 60 元再更正为 45 元变 135 元 → 重启恢复 135 元）。
- **Flow C（多人同行房间协同）**：通过（建房入房 → `public` 共享 `sharedFacts/sharedQuestions` 而 `private` 严格不泄露 → 登记定向追问 → 成员提交回答 → 发布权威快照 → 对端同步保留独立 25 元私人账本）。

## 构建与检查摘要

- `node scripts/lumina36/check-wiring.mjs`：通过（0 失败）
- `node scripts/lumina36/run-all.mjs`：15/15 通过（含新增 `v370:flows` 及全部 rc2/rc3 回归）
- `node scripts/verify-web-assets.mjs`：70 通过，0 失败
- `.\gradlew.bat :qymap-app:testDebugUnitTest :qymap-app:assembleDebug :qymap-app:lintDebug`：BUILD SUCCESSFUL（退出码 0）
