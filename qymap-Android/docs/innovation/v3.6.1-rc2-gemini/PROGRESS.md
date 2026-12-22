# 清远社区共享地图 · Lumina 同行 v3.6.1-rc2 整改开发进度

- **正式开发根目录**：`C:\Users\linmi\Desktop\map`
- **Android 工程目录**：`C:\Users\linmi\Desktop\map\qymap-Android`
- **目标版本**：`versionName = "3.6.1-rc2"`，`versionCode = 28`（已写入 `qymap-app/build.gradle.kts`）
- **执行依据**：`01-Gemini第二阶段整改任务书.md`、`02-回归与真机验收.md`
- **未触碰范围**：未重跑第一阶段合并、未修改 `C:\Users\linmi\Desktop\map-workbuddy`、未部署生产环境、未触碰线上数据库、未在 Android 工程内创建重复后端。

## 阶段总览

| 阶段 | 内容 | 状态 | 实测结果摘要 |
| --- | --- | --- | --- |
| 阶段 1 | 检查现状、编写修复前失败复现用例并保留真实失败日志 | 已完成 | `ledger-rc2` (5/5 真实失败) + `adoption-rc2` (3/3 真实失败)，原始日志归档至 `local-deliverables/v3.6.1-rc2/TestReports/pre-fix-repro.log` |
| 阶段 2 | 费用账本整改与原子化持久化（L01–L05） | 已完成 | 稳定 `visitId`、剩余可退比例分配、消除 `paidBySpotId` 误抵扣、结清/部分付区分、精确小数转分、原子保存回滚，L01–L05 全部通过 |
| 阶段 3 | 统一候选计算、6 维版本控制与正式行程闭环（A01–A03） | 已完成 | 预览与采纳共用 `E.evaluateTripCandidate`、停留与延误闭环（15:50→16:13→15:48）、6 维版本向量全量校验、落盘后通知，A01–A03 全部通过 |
| 阶段 4 | 多人实时协同、断网持久化队列与后端原子条件提交（R01–R03） | 已完成 | 串行原子事务 `runAtomic`、权威路线快照同步、按账号隔离持久化队列与丢响应按原 `mutationId` 幂等重放，R01–R03 全部通过 |
| 阶段 5 | 六模块真实数据联动（M01–M03 + 原生端侧中文 OCR） | 已完成 | 接入 ML Kit 端侧中文 OCR + EXIF 方向修正、v33 禁用边绝不回退直线、v35 账号隔离记忆与真实双快照复盘、v36 手表回答接入手机二次确认，M01–M03 全部通过 |
| 阶段 6 | 版本升级、全套测试编译、APK 归档与真机验收交接 | 电脑端已完成 / 真机暂缓 | Node 14/14、Wiring 全通、Web 静态审计 70/70、JVM 单测 21/21、Debug/Release Lint 0 Errors、APK 与 SHA-256 已归档；**用户确认暂时跳过真机检测**，真机与双设备实测暂缓（未宣称正式放行） |

## 阶段 1 修复前真实失败证据（已固化）

日志文件：`local-deliverables/v3.6.1-rc2/TestReports/pre-fix-repro.log`

1. `L01` 失败：再次确认同一站时生成了新 `visitId`（`v_trip_default_s_cafe_2 !== v_trip_default_s_cafe_1`）并导致重复扣款。
2. `L02` 失败：3 人分摊 300 分分 3 次各退 100 分后，`成员 A 净支出不得为负（当前 -2 分）`。
3. `L03` 失败：重复到访同一地点时错误套用 `paidBySpotId` 抵扣前次实付，超预算方案返回 `feasible` 而非 `infeasible`。
4. `L04` 失败：98 元已确认结清仍按 105 元补算 7 元差额导致误判 `infeasible`。
5. `L05` 失败：存储写入失败时撤销历史已被污染（`1 !== 0`）。
6. `A01` 失败：存储失败时 `adoptGuardianProposal` 仍返回 `ok = true`。
7. `A02` 失败：基准算例忽略 `plannedStayMin`，初始返程算出 `915` 而非 `950 (15:50)`。
8. `A03` 失败：预算变更后旧建议仍返回 `ok = true`。

## 阶段 6 编译与测试总览（修复后）

- `node --check ../functions/_lib/{api.js,lumina/rooms.js,lumina/room-store.js}`：退出码 `0`
- `node scripts/lumina36/check-wiring.mjs`：全部通过（退出码 `0`，28 项扩展资源全部存在）
- `node scripts/lumina36/run-all.mjs`：**14/14 通过**（退出码 `0`，含 `v31–v36`、`integration`、`rc2:ledger`、`rc2:adoption`、`rc2:rooms`、`rc2:modules` 及全部 3 项隔离树 `legacy:rc3` 回归）
- `node scripts/verify-web-assets.mjs`：**70/70 通过**（退出码 `0`）
- `.\gradlew.bat :qymap-app:testDebugUnitTest`：**21/21 通过**（`CaptureContractUnitTest: 3`、`SpotDataNormalizerTest: 4`、`WebSecurityPolicyTest: 14`，0 failures）
- `.\gradlew.bat :qymap-app:assembleDebug`：**BUILD SUCCESSFUL**（`versionCode = 28`，`versionName = 3.6.1-rc2`，含 28 项扩展资源及 4 ABI 端侧 `libmlkit_google_ocr_pipeline.so`）
- `.\gradlew.bat :qymap-app:assembleDebugAndroidTest`：**BUILD SUCCESSFUL**（新增 `LuminaRc2UiInstrumentedTest`）
- `.\gradlew.bat :qymap-app:lintDebug` & `:qymap-app:lintRelease`：**BUILD SUCCESSFUL（0 Errors）**
- `adb devices -l`：用户明确指令 **暂时跳过真机检测**，因此 `connectedDebugAndroidTest`、真机中文 OCR/语音、双设备同行房间实测及测试环境 D1 联调统一标注为 **暂缓（待真机实测）**（严禁伪造，当前交付结论保持为 `v3.6.1-rc2` 电脑端验证候选版）。
