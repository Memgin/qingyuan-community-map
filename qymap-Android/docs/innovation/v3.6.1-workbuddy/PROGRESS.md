# v3.6.1 功能闭环与真实数据联动整改进度

基准版本：v3.6.0-dev · 整改依据：`01-v3.6.1整改任务书.md`、`02-真机验收与证据.md`

> 状态标记：✅ 完成（含自动化验证）· 🔶 代码完成，待真机验收 · ⬜ 未开始

## 第一阶段：Android 宿主接线 ✅（代码层，真机验收 🔶）

- `WebSecurityPolicy.kt`：新增 `resolveLuminaExtensionKey`（扩展资源路径白名单解析，防路径穿越）与
  `isAllowedLuminaApiPath`（房间 API 同源放行清单，方法+路径精确匹配）。
- `MainActivity.java`：重写 `shouldInterceptRequest` 的 lumina 分支：
  - 27 个 `extensions/**` JS/CSS/JSON 资源经安全解析后从 APK assets 提供（MIME 按扩展名映射）；
  - `/api/lumina/*` 房间接口放行到网络栈（不拦 404）；
  - 未匹配路径仍返回 404；未关闭任何安全检查，未放行任意资源。
- 新增 JVM 单元测试（`WebSecurityPolicyTest.kt`）覆盖路径穿越、越界路径、API 白名单。
- `check-wiring.mjs` 升级：W13 校验 index.html 引用的 27 个扩展资源全部随包存在，
  W12b 校验 Kotlin API 白名单与 api.js 路由一致。63 项检查全部通过。
- Gradle 编译 + 单元测试：见第六阶段记录。

## 第二阶段：统一真实行程数据 ✅（代码层，真机验收 🔶）

- `lumina-v3-ui.js`：
  - V3 状态新增 `tripId / routeRevision / matrixVersion / edgeOverrides`；
  - `saveDraft/loadDraft` 持久化正式路线与版本（应用重启后保留）；
  - `verifyFinalRoute` 发布/重验正式路线，内容变化时递增 `routeRevision`；
  - `buildSpotSnapshot` 将 `edgeOverrides` 人工修正写入通行矩阵，矩阵真实参与求解；
  - 新增受控入口 `getTripContext`（行程上下文快照）、`setEdgeOverride/clearEdgeOverride`、
    `adoptGuardianProposal`、`undoLastStep` 复核。
- 修复 `getFinalRouteSnapshot` 直接返回内部引用的泄漏（现返回深拷贝）。
- `host.js`：`verifyRoute` 不再把"入口未配置"伪装成成功；新增 `getTripContext` 等受控桥。
- 清除写死数据：集合点 M / 成员 A B / 固定出发返程时间 / 固定延误 23 分钟等在正式流程中
  已全部改为读取当前用户真实行程；样例数据仅保留在 `dev_mode` 开关下并有醒目标注。

## 第三阶段：真实动态重规划 ✅（代码层，真机验收 🔶）

- `boot.js` 守护面板重构为真实数据驱动：
  - trip 由 `getTripContext` + 正式路线快照构建（真实边耗时、真实时间轴、真实成员与预算）；
  - `tripLegs/computeNextStop` 基于真实时间轴计算下一未完成站点；
  - 延误/关闭/到达事件由真实行程边生成，不再用"B→M +23 分钟"演示数据；
  - 建议生成 → 复验（`verifyForAdoption`，校验版本与硬约束）→ `adoptGuardianProposal`
    真正回写正式路线，同步地图/结果页/行程版本/守护状态；
  - 采纳结果持久化在草稿（重启保留）；房间在线时向房间发布新版本。
- `v34/proposal.js`+`v34/session.js`：引擎求解使用带人工修正的真实矩阵。

## 第四阶段：多人房间真实联动 ✅（代码层，真机验收 🔶）

- `MainActivity.java`：Lumina WebView 的房间请求经 `isAllowedLuminaApiPath` 放行；
  登录态复用现有共享令牌（`readSharedAuthToken` / `hasSharedAuthToken`），
  `v32/client.js` 请求自动携带 Authorization。
- `functions/_lib/lumina/room-store.js`：
  - 内存与 D1 两套存储新增 `putConditional`（版本条件更新）与 `insertRoomIfAbsent`；
  - 修复内存存储 `get()` 返回活引用导致条件比较被自增污染的 bug（现返回副本）。
- `functions/_lib/lumina/rooms.js`：全部写入流程改为「条件更新序列化点先行 → 成员/事件写入」，
  杜绝半写入；事件行持有 seq 前置生成；幂等 mutation 表保持 INSERT-if-absent。
- 并发语义：同 baseRevision 并发提交仅一次推进，另一次 409 `version_conflict`（客户端刷新重试）；
  重复 mutationId 同载荷幂等命中，不同载荷存储层抛冲突。
- 新增测试 32D（并发与幂等）：`scripts/lumina36/v32/rooms.test.mjs`。
- `v32/sync.js`：401 停止轮询并上报认证失效，不再按离线退避假装重试。

## 第五阶段：其他创新模块整改 ✅（代码层，真机验收 🔶）

- OCR：工作区无已核实兼容的本地 OCR SDK，`UnavailableOcrAdapter` 如实返回
  `capability_unconfigured`（不伪造结果）；选图→降采样→OCR 的原生链路已接线，接入 SDK 后即生效。
- 语音：`SystemSpeechAdapter`（系统 SpeechRecognizer）经 `QYLumina36Native` 桥真实接入；
  Manifest 声明 `RECORD_AUDIO`（运行时授权）；授权→续启、拒绝→如实报错；
  识别结果经 `lumina36-native` 自定义事件回传，实时追加到导入面板文本框。
- 个人偏好记忆：`v35/memory.js` 修复 `clearAll/clearExpired` 删错键的 bug；
  存储键含 userId，真实账号间互相隔离；跨行程记忆默认关闭、需明确授权。
- 行程复盘：读取真实行程（时间轴/花费台账/完成站点），不注入演示数据。
- 设备协同：`v36/device-hub` 与真实行程事件联动（下一站/出发时间来自真实时间轴）；
  未接入真实手表时显示「设备能力未接入」；模拟手表仅在 `dev_mode` 下出现并明确标注，
  且使用当前真实行程数据。

## 第六阶段：编译、测试与真机验证 🔶（进行中）

- Node.js 专项测试：`run-all.mjs` 10/10 通过（v31–v36 + integration + 3 项历史回归）。
- 接线检查：`check-wiring.mjs` 63 项全部通过。
- Gradle：`:qymap-app:testDebugUnitTest`、`:qymap-app:assembleDebug`、`:qymap-app:lintDebug`
  —— 结果见下方【编译记录】。
- 真机测试：待用户配合逐步执行（依据 02-真机验收与证据.md），每步一项、按反馈记录。

## 编译记录

| 时间 | 命令 | 结果 |
| --- | --- | --- |
| 2026-12-19 | `:qymap-app:testDebugUnitTest`（JDK 17 Temurin，Gradle 9.6.0，AGP 9.5.0） | ✅ 18 个单测全部通过（0 失败）：SpotDataNormalizerTest 4 + WebSecurityPolicyTest 14（含 v3.6.1 新增扩展路径/白名单用例） |
| 2026-12-19 | `:qymap-app:assembleDebug` | ✅ Debug APK 生成：`qymap-app/build/outputs/apk/debug/qymap-app-debug.apk` |
| 2026-12-19 | `:qymap-app:lintDebug`（4G 堆） | ✅ BUILD SUCCESSFUL，报告 `qymap-app/build/reports/lint-results-debug.html` |

说明：首次 lint 因 daemon 堆 2G 崩溃（JVM EXCEPTION_ACCESS_VIOLATION），提高至 4G 后通过；非代码问题。

## 未完成事项

1. OCR 本地识别 SDK 未接入（如实降级，等待核实兼容依赖；接入点已就绪）。
2. 全部真机验收（02 文档清单）与双设备房间联动验证待执行。
3. 生产部署：明确不执行；房间 API 验证使用隔离环境。
