# HANDOFF · v3.6 交接（源码阶段可交接，不作比赛放行结论）

交回负责人后按本清单执行。本轮只交清单，不执行以下任何一项。

## 一、变更清单（新增/修改文件，按模块）

### 新增：端侧扩展层 `qymap-app/src/main/assets/lumina/extensions/`
| 文件 | 入口（导出） | 调用者 | 关闭方式 |
|---|---|---|---|
| shared/contracts.js | makeEvent/validateEvent/validateSegment/validateProposal/checkRevision/err 等 | 全部模块与测试 | 纯函数，无资源 |
| shared/store.js | Store/MemoryStorage/scope* | flags/各模块 | dispose 不需要（storage 注入） |
| shared/flags.js | Flags 构造器（六开关，默认全关） | boot.js、S01 测试 | resetAll() |
| shared/host.js | Host（snapshot/subscribe/submitInput/requestParse/requestClarify/chooseOption/requestReplan/confirmProposal/verifyRoute/undoLastStep/projectToMainMap） | boot.js、面板 | dispose()（清定时器与订阅） |
| shared/styles.css | — | index.html link | — |
| v31/redact.js · import.js · review.js · capture.js | createImportSession/createReviewSession/createCapture | boot.js renderImportPanel | session.cancel()/capture.dispose() |
| v32/client.js · sync.js · room-view.js | createRoomClient/createSyncLoop/buildView | boot.js renderRoomsPanel | client.dispose()/sync.stop() |
| v33/provider.js · cache.js · matrix.js · edge-editor.js | createFixtureProvider/createSegmentCache/createMatrix/listEdges | boot.js renderMatrixPanel | matrix.dispose() |
| v34/risk.js · timeline.js · session.js · proposal.js | createSession/createProposalEngine/computeTimeline/classifyRisk | boot.js renderGuardianPanel | session.dispose() |
| v35/memory.js · confidence.js · preferences.js | createMemory/assess/buildSoftSuggestions/buildReviewCard | boot.js renderMemoryPanel | clearAll()/disableCrossTrip() |
| v36/protocol.js · device-hub.js · watch-preview.js | makeMessage/createDeviceHub/createSimulatedWatch | boot.js renderCompanionPanel | hub.dispose()/unbind() |
| boot.js | window.Lumina36Boot（entriesFor/openEntry/closeOverlay） | index.html | closeOverlay() |

### 新增：原生适配器（**未编译**，注册点见 §三）
- `kotlin/com/qingyuan/communitymap/capture/MediaPickerContract.kt`（系统选择器单张图、取消/类型/大小校验、降采样）
- `kotlin/com/qingyuan/communitymap/capture/OcrServiceAdapter.kt`（接口 + UnavailableOcrAdapter + 降采样预处理）
- `kotlin/com/qingyuan/communitymap/capture/SystemSpeechAdapter.kt`（SpeechRecognizer；拒权/服务缺失/超时/取消；requestId 防过期回调）
- `kotlin/com/qingyuan/communitymap/mobility/MobilityEventAdapter.kt`（统一事件构造；DENIED→null 强制手动路径；无 Service、无后台定位）
- `kotlin/com/qingyuan/communitymap/companion/CompanionTransport.kt`（消息模型镜像 + 传输接口 + UnavailableCompanionTransport + CompanionQueue）

### 新增：服务端
- `functions/_lib/lumina/rooms.js`（房间纯业务逻辑；存储适配器注入）
- `functions/_lib/lumina/room-store.js`（MemoryRoomStore 测试用 / createD1RoomStore 部署用）
- `migrations/migration-lumina-rooms.sql`（5 新表，见 MIGRATION.md）

### 修改（最小化，逐处列出）
| 文件 | 修改内容 |
|---|---|
| `qymap-app/.../lumina/lumina-v3-ui.js` | 导出对象新增受控入口 `submitExternalMembers`、`getFinalRouteSnapshot`（末尾，约 40 行，不动既有逻辑） |
| `qymap-app/.../lumina/lumina-v3-engine.js` | 1 行正则：`我们[仨俩几人]*加起来` → `我们[仨俩几三个人\d]*加起来`（保护测试：31C + rc3 回归） |
| `qymap-app/.../lumina/index.html` | 末尾新增 link + 26 个 script 标签 + fixture 内联 JSON + boot（不改动既有 DOM/逻辑） |
| `qymap-app/.../security/WebSecurityPolicy.kt` | LUMINA_ALLOWED_BRIDGE_OPS 增加 6 个 `ext36*` op |
| `functions/_lib/api.js` | 顶部 import 2 个新模块；dispatch 增加 10 条路由；新增 `luminaRoomsService/luminaRoomsDispatch`（约 70 行） |
| `qymap-app/build.gradle.kts` | versionName 3.0.1-rc3 → **3.6.0-dev**，versionCode 26 → **27**（27 未占用） |

### 新增：测试与夹具 `scripts/lumina36/`
- `fixtures/{demo-36,matrix-edges,guardian-sample}.json`（合成样例，标注虚构）
- `v31/import.test.mjs`、`v32/rooms.test.mjs`、`v33/matrix.test.mjs`、`v34/guardian.test.mjs`、`v35/memory.test.mjs`、`v36/companion.test.mjs`、`integration/e2e.test.mjs`
- `run-all.mjs`（含旧 rc3 脚本隔离树复跑）、`check-wiring.mjs`

### 新增：文档（本目录）
PROGRESS.md、API.md、DEPENDENCIES.md、MIGRATION.md、TEST-REPORT.md、HANDOFF.md（本文件）。

## 二、MainActivity / 原生接线说明（集成人交接项，本轮未改 MainActivity）

MainActivity 保持零修改（避免未编译风险）。接入新桥 op 时在 `handleBridgeMessage` 的 Lumina 分支增加：

```kotlin
case "ext36PickImage" -> {
    // lumina36Picker 为 MediaPickerContract(activity)，需在 onCreate 中 register()
    val ok = lumina36Picker.launch { result -> replyToJs(replyProxy, toExt36Json("pickImage", result)) }
    if (!ok) replyToJs(replyProxy, """{"op":"ext36PickImage","ok":false,"code":"capability_unconfigured"}""")
}
case "ext36Recognize" -> { /* OcrInputPreparer.prepare(bytes, 2048) → ocr.recognizeLines(...) */ }
case "ext36StartSpeech" / "ext36CancelSpeech" -> { /* SystemSpeechAdapter(context, mainHandler) */ }
case "ext36MobilityEvent" -> { /* MobilityEventAdapter.buildLocationEvent(...) → 回传 JSON 事件 */ }
case "ext36CompanionSend" -> { /* CompanionQueue + 已配置的 CompanionTransport */ }
```

JS 侧经受信 WebMessage 通道把 `window.QYLumina36Native` 暴露为上述方法映射；未注册任何 op 时 capture/capability 探测自动降级，无需 JS 改动。

## 三、待负责人验证清单（按依赖顺序）

| # | 事项 | 前置 | 对应模块 |
|---|---|---|---|
| 1 | Gradle 编译 + 静态分析通过（含 5 个新 Kotlin 文件、3 处既有文件修改） | JDK/SDK | 全部 |
| 2 | 模拟器/真机安装 3.6.0-dev(27)：六开关全关冒烟 = rc3 行为；逐个开启逐项冒烟 | #1 | 开关回退 |
| 3 | v3.1：系统选择器选图、OCR SDK 选型与接入（DEPENDENCIES A1）、语音权限（A2）、手动文本全流程 | #2 | v31 |
| 4 | v3.2：临时库跑迁移（MIGRATION 6 步）→ 部署 functions → 双设备建房/加入/提交/追问/回答/发布/离开/关闭 | #1（网页端） | v32 |
| 5 | v3.3：路网服务商与接口核实（A4）→ 服务端代理接入 → 真实坐标数据替换 fixture | #4 | v33 |
| 6 | v3.4：真机定位授权与手动事件对照；通知触达；后台耗电评估（当前无后台服务） | #2 | v34 |
| 7 | v3.5：真实账号下记忆保存/清空/撤回；社区地点可信度数据源核实 | #2 | v35 |
| 8 | v3.6：OPPO 手表型号与 SDK 核实（A5）→ 真实通道接入 → 模拟手表对照联调 | #2 | v36 |
| 9 | AI 额度与匿名检查：interpret 路由限流与 401 行为复验 | #4 | 后端 |
| 10 | 匿名与隐私：审计 room_events 表确认无私密字段外泄；确认 APK 内无密钥 | #4/#9 | 安全 |

## 四、能力状态声明（复述，防止误读）

- **JS 已运行**：v31–v36 + 集成 + 接线 + rc3 回归（exit=0，见 TEST-REPORT.md）。
- **原生仅静态检查**：5 个 Kotlin 文件存在且桥名镜像一致，**未编译**。
- **云端未部署**：rooms 路由语法与导入检查通过；线上 D1、真实流量未验证。
- **设备仅模拟**：模拟手表双向贯通；真实手表链路未接入。
- 完成标准为「源码阶段可交接」；本版本为 3.6.0-dev 源码候选版（versionCode 27），**不是正式版**，rc4 暂存事项未处理。
